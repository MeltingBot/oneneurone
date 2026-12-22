// ─── Synapse Service ────────────────────────────────────────
//
// Multi-backend LLM adapter.
// Supports: Ollama, LM Studio, OpenAI, Anthropic, Custom, WebLLM (in-browser).
// Uses native fetch + ReadableStream for streaming.
// WebLLM uses a Web Worker + MLC-compiled models for in-browser WebGPU inference.

import type { SynapseConfig, SynapseProvider, LLMMessage, ContextFormat, ModelCapabilities } from '../types/neurone.ts';
import { transformersAdapter } from './transformersAdapter.ts';
import { makeProviderError, makeOllamaWindowError, ProviderError } from './providerError.ts';
import { assertRequestAllowed, reportRequest } from './requestGate.ts';
import { isRemoteEndpoint } from './endpointLocality.ts';
import { buildToolRequest, parseToolResponse, promptChars } from './toolProtocol.ts';
import type { ToolTurnMessage, ToolSpec, ToolTurnResult } from './toolProtocol.ts';
import { PROVIDERS_LOCKED, getLockedProvider, toLockedConfig } from '../edition.ts';

// ─── Token budgets per task ─────────────────────────────────

export type LLMTask =
  | 'dialogue'       // Chat with the graph
  | 'classify'       // Document classification
  | 'ner'            // Entity extraction (JSON)
  | 'report'         // Full report generation
  | 'section'        // Single section regeneration
  | 'verification'   // Report cross-check (JSON)
  | 'analysis'       // Graph pattern analysis (JSON)
  | 'crossAnalysis'  // Cross-investigation analysis (JSON)
  | 'ocr'            // Vision OCR (scanned PDF → text)
  | 'coherence';     // Coherence analysis (per-entity, small calls)

// local   = Ollama, LM Studio (conservative — smaller context windows)
// cloud   = Anthropic, Custom (capable, all tokens go to output)
// openai  = OpenAI (reasoning models consume tokens for internal CoT)
// browser = WebLLM (most MLC models support 4096 context window)
const TOKEN_BUDGETS: Record<LLMTask, { local: number; cloud: number; openai: number; browser: number }> = {
  dialogue:      { local:  2048, cloud:  4096, openai:  4096, browser:  1024 },
  classify:      { local:   256, cloud:   256, openai:   256, browser:   256 },
  ner:           { local: 16384, cloud: 16384, openai: 65536, browser:  4096 },
  report:        { local:  8192, cloud: 16384, openai: 16384, browser:  4096 },
  section:       { local:  2048, cloud:  8192, openai: 16384, browser:  2048 },
  verification:  { local:  4096, cloud:  8192, openai: 16384, browser:  2048 },
  analysis:      { local:  4096, cloud:  8192, openai: 16384, browser:  2048 },
  crossAnalysis: { local:  4096, cloud:  8192, openai: 16384, browser:  2048 },
  ocr:           { local:  4096, cloud:  4096, openai:  4096, browser:  2048 },
  coherence:     { local:  2048, cloud:  4096, openai:  8192, browser:  2048 },
};

export function getTokenBudget(task: LLMTask, provider: SynapseProvider): number {
  const budget = TOKEN_BUDGETS[task];
  if (provider === 'openai') return budget.openai;
  if (provider === 'anthropic' || provider === 'mistral' || provider === 'custom') return budget.cloud;
  if (provider === 'transformersjs') return budget.browser;
  return budget.local;
}

/** Apply the right maxTokens for a given task, respecting user override for local providers.
 *  If model capabilities are known (from /v1/models), cap to max_completion_tokens. */
/** Tasks that write long text in one streamed answer */
const LONG_WRITING_TASKS: ReadonlySet<LLMTask> = new Set<LLMTask>(['report', 'section']);

export function withTaskBudget(config: SynapseConfig, task: LLMTask): SynapseConfig {
  const defaultBudget = getTokenBudget(task, config.provider);
  const isLocal = config.provider === 'ollama' || config.provider === 'lmstudio';
  let budget = defaultBudget;
  // For local providers, use the user-configured maxTokens directly (slider value)
  if (isLocal && config.maxTokens) {
    budget = Math.max(defaultBudget, config.maxTokens);
  }
  // Claude models that always think (Claude 5+): thinking tokens count against
  // max_tokens, so the task budget alone can be spent before any text is written.
  // A report or a section gets the model's whole output (128K, streamed): a
  // detailed report with thinking ran past 32K and was cut. It is a ceiling,
  // only the tokens produced are billed.
  if (config.provider === 'anthropic' && anthropicThinksByDefault(config.model)) {
    budget = LONG_WRITING_TASKS.has(task)
      ? ANTHROPIC_MAX_OUTPUT
      : Math.min(ANTHROPIC_MAX_OUTPUT, Math.max(ANTHROPIC_THINKING_FLOOR, budget * 2));
  }
  // OpenAI reasoning models: same story with their reasoning tokens
  if (config.provider === 'openai' && openaiIsReasoningModel(config.model)) {
    // GPT-5+: a report or a section gets the whole output (128K), as Claude 5
    budget = openaiHasLargeWindow(config.model) && LONG_WRITING_TASKS.has(task)
      ? OPENAI_MAX_OUTPUT
      : Math.max(OPENAI_REASONING_FLOOR, budget);
  }
  // Cap to model's max_completion_tokens if known
  const caps = _modelCapsCache.get(config.model);
  if (caps?.maxCompletionTokens && budget > caps.maxCompletionTokens) {
    budget = caps.maxCompletionTokens;
  }
  return { ...config, maxTokens: budget };
}

// ─── WebGPU detection ────────────────────────────────────────

/** WebGPU is required for in-browser LLM (no WASM fallback). */
export function hasWebGPU(): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && !!navigator.gpu;
}

// ─── Mixed content detection ────────────────────────────────

function isMixedContent(endpoint: string): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.protocol !== 'https:') return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:') return false;
    const host = url.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
    return true;
  } catch {
    return false;
  }
}

function throwMixedContentError(endpoint: string): never {
  throw new Error(
    `Contenu mixte bloque : impossible d'appeler ${endpoint} (HTTP) depuis une page HTTPS. `
    + 'Le navigateur bloque les requetes HTTP non-localhost depuis un site HTTPS. '
    + 'Solutions : (1) Accedez a Ollama via localhost au lieu d\'une IP LAN, '
    + '(2) Configurez un reverse-proxy HTTPS devant Ollama, '
    + '(3) Accedez a ZeroNeurone en HTTP pour le developpement.',
  );
}

function checkMixedContent(endpoint: string): void {
  if (isMixedContent(endpoint)) throwMixedContentError(endpoint);
}

// ─── Internal helpers ───────────────────────────────────────

function buildHeaders(config: SynapseConfig): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (config.provider === 'anthropic') {
    if (config.apiKey) headers['x-api-key'] = config.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else {
    if (config.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;
  }
  return headers;
}

/** Build multimodal content array for Anthropic when images are present. */
function buildAnthropicContent(msg: LLMMessage): string | unknown[] {
  if (!msg.images?.length) return msg.content;
  const parts: unknown[] = [];
  for (const dataUri of msg.images) {
    // data:image/jpeg;base64,/9j/4AAQ... → extract media_type + raw base64
    const match = dataUri.match(/^data:(image\/[^;]+);base64,(.+)$/s);
    if (match) {
      parts.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
    }
  }
  parts.push({ type: 'text', text: msg.content });
  return parts;
}

/** Build multimodal content array for OpenAI/Ollama when images are present. */
function buildOpenAIContent(msg: LLMMessage): string | unknown[] {
  if (!msg.images?.length) return msg.content;
  const parts: unknown[] = [{ type: 'text', text: msg.content }];
  for (const dataUri of msg.images) {
    parts.push({ type: 'image_url', image_url: { url: dataUri } });
  }
  return parts;
}

/** Resolve the actual endpoint URL for a request. */
function resolveEndpoint(config: SynapseConfig): string {
  if (config.provider === 'anthropic') return config.endpoint;
  // Ollama: use native /api/chat (supports options.num_ctx)
  if (config.provider === 'ollama') return `${getOllamaBase(config.endpoint)}/api/chat`;
  // OpenAI-compatible: accept a full /chat/completions URL or an API base
  // (e.g. https://host/api/v1 for Open WebUI or a reverse-proxied gateway).
  return withPath(config.endpoint, (path) => {
    if (/\/chat\/completions$/.test(path)) return path;
    return path ? `${path}/chat/completions` : '/v1/chat/completions';
  });
}

/** Ollama base URL, keeping any reverse-proxy path prefix. */
function getOllamaBase(endpoint: string): string {
  return endpoint
    .replace(/\/+$/, '')
    .replace(/\/v1\/chat\/completions$/, '')
    .replace(/\/api\/chat$/, '')
    .replace(/\/+$/, '');
}

/** OpenAI-compatible models URL, derived from the chat URL or API base. */
function resolveModelsEndpoint(endpoint: string): string {
  return withPath(endpoint, (path) => {
    const base = path.replace(/\/chat\/completions$/, '');
    return base ? `${base}/models` : '/v1/models';
  });
}

/** Rewrite the URL path (trailing slashes stripped), preserving host and query string. */
function withPath(endpoint: string, rewrite: (path: string) => string): string {
  try {
    const url = new URL(endpoint);
    url.pathname = rewrite(url.pathname.replace(/\/+$/, ''));
    return url.toString();
  } catch {
    return endpoint;
  }
}

/** Anthropic models that reject the `temperature` parameter (reasoning / new generations). */
/** Output room for Claude models that think by default: thinking + answer.
 *  max_tokens is a ceiling, only the tokens produced are billed. */
const ANTHROPIC_THINKING_FLOOR = 32000;
const ANTHROPIC_MAX_OUTPUT = 128000;

/** Claude 5+ models run adaptive thinking when `thinking` is omitted (Opus 5.5
 *  cannot turn it off), and the thinking tokens count against max_tokens. */
function anthropicThinksByDefault(model: string): boolean {
  return /claude-(opus|sonnet|haiku|fable|mythos)-[5-9]/i.test(model);
}

/** Whether the model's thinking is counted in its output budget: a cap sized
 *  for the answer alone would leave it no room to write. */
export function thinksInOutputBudget(config: Pick<SynapseConfig, 'provider' | 'model'>): boolean {
  if (config.provider === 'anthropic') return anthropicThinksByDefault(config.model);
  if (config.provider === 'openai') return openaiIsReasoningModel(config.model);
  return false;
}

/** OpenAI reasoning models (o1, o3, o4, gpt-5…) also spend max_completion_tokens
 *  on reasoning. The `-chat` variants do not reason and cap output at 16384. */
const OPENAI_REASONING_FLOOR = 32000;
const OPENAI_MAX_OUTPUT = 128000;
/** GPT-5 and later (not the `-chat` variants, 128K): 400K window, 128K output */
function openaiHasLargeWindow(model: string): boolean {
  return /^gpt-([5-9]|\d{2,})/i.test(model) && !/chat/i.test(model);
}
function openaiIsReasoningModel(model: string): boolean {
  return /^(o[1-9]|gpt-5)/i.test(model) && !/chat/i.test(model);
}

/** Claude models that accept `output_config.effort` (Opus 4.5+, Sonnet 4.6, Claude 5+).
 *  Sonnet 4.5, Haiku 4.5 and older reject it. */
function anthropicSupportsEffort(model: string): boolean {
  return /claude-opus-4-[5-9]|claude-sonnet-4-[6-9]/i.test(model) || anthropicThinksByDefault(model);
}

/** Whether the configured thinking effort is sent for this provider and model. */
export function supportsReasoningEffort(config: Pick<SynapseConfig, 'provider' | 'model'>): boolean {
  if (config.provider === 'anthropic') return anthropicSupportsEffort(config.model);
  // o1-mini / o1-preview predate `reasoning_effort`
  if (config.provider === 'openai') return openaiIsReasoningModel(config.model) && !/^o1-(mini|preview)/i.test(config.model);
  return false;
}

const TRUNCATED_HINT = '\n\n---\n⚠ Reponse tronquee. Essayez un modele plus puissant (icone Neurone).';
const THINKING_EXHAUSTED_ERROR = 'Le modele a utilise tout son budget de sortie pour reflechir, '
  + 'sans produire de reponse. Choisissez une longueur de reponse plus courte ou reessayez.';

function anthropicSupportsTemperature(model: string): boolean {
  // Claude Opus 4.7+ and Claude 5+ deprecate `temperature`
  if (/claude-opus-4-[7-9]/i.test(model)) return false;
  if (/claude-(opus|sonnet|haiku)-[5-9]/i.test(model)) return false;
  return true;
}

/**
 * Merge all system messages into a single leading system message.
 * Order is preserved (stable/cacheable blocks first), so providers with
 * prefix KV-caching (Ollama, LM Studio) reuse the shared context prefix
 * across tasks. Also avoids multi-system quirks on OpenAI-compatible
 * servers and WebLLM chat templates.
 */
export function mergeSystemMessages(messages: LLMMessage[]): LLMMessage[] {
  const systems = messages.filter((m) => m.role === 'system');
  if (systems.length <= 1) return messages;
  const merged: LLMMessage = {
    role: 'system',
    content: systems.map((m) => m.content).join('\n\n'),
  };
  return [merged, ...messages.filter((m) => m.role !== 'system')];
}

/** Ollama truncates the context window from the LEFT — the system prompt goes first.
 *  Sizing `num_ctx` on the output budget alone (the previous `maxTokens * 2`) silently
 *  drops the NER instructions on large documents. Size it on the real prompt instead. */
const MIN_NUM_CTX = 4096;
const MAX_NUM_CTX = 32768;

function resolveNumCtx(
  formattedMessages: { content: string | unknown[] }[],
  maxTokens: number,
): { numCtx: number; inputTokens: number } {
  let inputChars = 0;
  for (const m of formattedMessages) {
    if (typeof m.content === 'string') inputChars += m.content.length;
    else for (const part of m.content) {
      const text = (part as { text?: string }).text;
      if (typeof text === 'string') inputChars += text.length;
    }
  }
  return numCtxForChars(inputChars, maxTokens);
}

/** Ollama window for a prompt of `inputChars` characters and an output budget */
function numCtxForChars(inputChars: number, maxTokens: number): { numCtx: number; inputTokens: number } {
  // Same heuristic as contextBuilderService.estimateTokens, plus 10% headroom for
  // chat-template overhead and tokenizer variance.
  const inputTokens = Math.ceil(Math.ceil(inputChars / 3.5) * 1.1);
  const needed = inputTokens + maxTokens;
  // Never go below what the old `maxTokens * 2` would have allocated — the local
  // token slider goes up to 128K and users who raised it chose that memory cost.
  const ceiling = Math.max(MAX_NUM_CTX, maxTokens * 2);
  let ctx = MIN_NUM_CTX;
  while (ctx < needed && ctx < ceiling) ctx *= 2;
  return { numCtx: Math.min(ctx, ceiling), inputTokens };
}

function buildRequestBody(
  config: SynapseConfig,
  messages: LLMMessage[],
  streaming: boolean,
  jsonMode = false,
): string {
  if (config.provider === 'anthropic') {
    // System messages become system blocks; blocks flagged `cache` get a
    // cache_control breakpoint (cached reads cost 10% of input price).
    const systemMsgs = messages.filter((m) => m.role === 'system');
    const systemBlocks = systemMsgs.map((m) => ({
      type: 'text',
      text: m.content,
      ...(m.cache && { cache_control: { type: 'ephemeral' } }),
    }));
    const chatMessages = messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: buildAnthropicContent(m) }));
    const includeTemp = config.temperature != null && anthropicSupportsTemperature(config.model);
    const effort = config.reasoningEffort && supportsReasoningEffort(config) ? config.reasoningEffort : null;
    return JSON.stringify({
      model: config.model,
      max_tokens: config.maxTokens ?? 4096,
      ...(effort && { output_config: { effort } }),
      ...(systemBlocks.length > 0 && { system: systemBlocks }),
      messages: chatMessages,
      stream: streaming,
      ...(includeTemp && { temperature: config.temperature }),
    });
  }
  if (config.provider === 'ollama') {
    // Ollama native /api/chat format
    const formattedMessages = mergeSystemMessages(messages).map((m) => ({
      role: m.role,
      content: buildOpenAIContent(m),
      ...(m.images?.length ? { images: m.images.map((d) => d.replace(/^data:[^;]+;base64,/, '')) } : {}),
    }));
    const { numCtx, inputTokens } = resolveNumCtx(formattedMessages, config.maxTokens ?? 4096);
    // Ollama does not refuse a prompt larger than num_ctx: it drops its
    // beginning (system prompt, graph data) and answers anyway. Refuse it here.
    if (inputTokens >= numCtx) throw makeOllamaWindowError(inputTokens, numCtx);
    return JSON.stringify({
      model: config.model,
      messages: formattedMessages,
      stream: streaming,
      options: {
        temperature: config.temperature ?? 0.7,
        num_ctx: numCtx,
        num_predict: config.maxTokens ?? 4096,
      },
      keep_alive: '5m',
      ...(jsonMode && { format: 'json' }),
    });
  }
  const isOpenAI = config.provider === 'openai';
  const maxTokensKey = isOpenAI ? 'max_completion_tokens' : 'max_tokens';
  const formattedMessages = mergeSystemMessages(messages).map((m) => ({
    role: m.role,
    content: buildOpenAIContent(m),
  }));
  return JSON.stringify({
    model: config.model,
    messages: formattedMessages,
    ...(!isOpenAI && { temperature: config.temperature ?? 0.7 }),
    [maxTokensKey]: config.maxTokens ?? 4096,
    ...(isOpenAI && config.reasoningEffort && supportsReasoningEffort(config) && { reasoning_effort: config.reasoningEffort }),
    stream: streaming,
    ...(jsonMode && { response_format: { type: 'json_object' } }),
  });
}

// ─── Content normalization ──────────────────────────────────

/**
 * Normalize OpenAI-style message/delta content that may be a plain string or
 * an array of content parts. Mistral (and some OpenAI-compatible servers)
 * return `content` as `[{ type: 'text', text: '...' }]` instead of a string.
 * Concatenating such an array onto a string yields "[object Object]" — this
 * unwraps the text parts so streaming and JSON parsing stay correct.
 */
function extractTextContent(content: unknown): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as { text?: unknown; content?: unknown };
          if (typeof p.text === 'string') return p.text;
          if (typeof p.content === 'string') return p.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

// ─── Error parsing ──────────────────────────────────────────

/** Clearer wording for the provider errors analysts run into most. */
function explainApiError(message: string, type?: string): string {
  if (/credit balance is too low/i.test(message)) {
    return 'Credit Anthropic epuise : rechargez le compte (Plans & Billing sur console.anthropic.com), puis reessayez.';
  }
  if (/insufficient_quota|exceeded your current quota/i.test(`${type ?? ''} ${message}`)) {
    return 'Quota OpenAI epuise : verifiez la facturation du compte (platform.openai.com), puis reessayez.';
  }
  if (type === 'overloaded_error' || /^overloaded$/i.test(message)) {
    return 'Le service du fournisseur est surcharge. Reessayez dans un instant.';
  }
  return message;
}

/** Error carried by a parsed body or stream event, in the Anthropic
 *  (`{ type: "error", error: { type, message } }`), OpenAI (`{ error: { message } }`)
 *  or Ollama (`{ error: "..." }`) shape. Null when the object is not an error. */
function extractApiError(json: any): { message: string; type?: string } | null {
  if (!json || typeof json !== 'object') return null;
  if (typeof json.error === 'string') return { message: json.error };
  if (json.error && typeof json.error.message === 'string') {
    const type = json.error.type ?? json.error.code;
    return { message: json.error.message, type: typeof type === 'string' ? type : undefined };
  }
  return null;
}

/** Typed error for a failed request (status 0: error event inside a stream). */
function apiError(status: number, found: { message: string; type?: string }): Error {
  const detail = found.type && !found.message.includes(found.type)
    ? `${found.message} (${found.type})`
    : found.message;
  const explained = explainApiError(found.message, found.type);
  return makeProviderError(status, detail, explained !== found.message ? explained : detail);
}

function parseApiError(status: number, text: string): Error {
  try {
    const json = JSON.parse(text);
    const fromError = extractApiError(json);
    if (fromError) return apiError(status, fromError);
    if (typeof json?.message === 'string') return apiError(status, { message: json.message });
  } catch {
    // not JSON
  }
  return makeProviderError(status, text);
}

// ─── Connection test ────────────────────────────────────────

export async function testConnection(config: SynapseConfig): Promise<boolean> {
  // WebLLM: check WebGPU support then load model
  if (config.provider === 'transformersjs') {
    if (!hasWebGPU()) {
      throw new Error('WebGPU is not available in this browser. Enable it in chrome://flags or use a compatible browser.');
    }
    // Let errors propagate — handleTest in SynapseConfig displays them
    const modelId = config.endpoint || config.model || TRANSFORMERSJS_MODELS[0];
    await transformersAdapter.ensureLoaded(modelId);
    return true;
  }

  // Throw before try/catch so the error propagates to the UI
  assertRequestAllowed();
  checkMixedContent(config.endpoint);
  try {
    const headers = buildHeaders(config);
    const testMessages: LLMMessage[] = [{ role: 'user', content: 'ping' }];
    const body = buildRequestBody(
      { ...config, maxTokens: 5 },
      testMessages,
      false,
    );
    const response = await fetch(resolveEndpoint(config), {
      method: 'POST',
      headers,
      body,
    });
    return response.ok;
  } catch {
    return false;
  }
}

// ─── Output budget that fits the model window ───────────────

/** Below this, a retry would leave no room for an answer (reasoning models think first). */
const MIN_FITTED_OUTPUT = 1024;

/**
 * vLLM (and similar servers) refuse a request whose input + max_tokens exceed
 * the model window, even when the input alone fits. Their message gives the
 * exact figures: returns the output budget that fits, or null when the input
 * itself is too long (or the message gives no figures).
 */
function fittingMaxTokens(err: unknown, config: SynapseConfig): number | null {
  if (!(err instanceof ProviderError) || err.kind !== 'context') return null;
  if (config.provider === 'anthropic' || config.provider === 'ollama' || config.provider === 'transformersjs') return null;
  const window = err.detail.match(/maximum context length is (\d+)/i);
  const input = err.detail.match(/(\d+) in the messages/i) ?? err.detail.match(/has (\d+) input tokens/i);
  if (!window || !input) return null;
  const room = Number(window[1]) - Number(input[1]) - 16;
  const requested = config.maxTokens ?? 4096;
  return room >= MIN_FITTED_OUTPUT && room < requested ? room : null;
}

// ─── Streaming message ──────────────────────────────────────

export async function sendMessage(
  config: SynapseConfig,
  messages: LLMMessage[],
  onChunk: (chunk: string) => void,
  signal?: AbortSignal,
  outputFitted = false,
): Promise<string> {
  // WebLLM: route to Web Worker adapter (single system message expected)
  if (config.provider === 'transformersjs') {
    const modelId = config.endpoint || config.model || TRANSFORMERSJS_MODELS[0];
    return transformersAdapter.generate(
      modelId, mergeSystemMessages(messages), config.maxTokens ?? 512,
      config.temperature ?? 0.7, onChunk, signal,
    );
  }

  assertRequestAllowed();
  checkMixedContent(config.endpoint);
  const headers = buildHeaders(config);
  const body = buildRequestBody(config, messages, true);
  const endpoint = resolveEndpoint(config);
  reportRequest({ model: config.model, bytes: body.length, streaming: true, remote: isRemoteEndpoint(config) });

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal,
    body,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const err = parseApiError(response.status, text);
    learnModelWindow(err, config);
    const fitted = outputFitted ? null : fittingMaxTokens(err, config);
    if (fitted) return sendMessage({ ...config, maxTokens: fitted }, messages, onChunk, signal, true);
    throw err;
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Response body not readable');
  }

  const decoder = new TextDecoder();
  let fullContent = '';
  let stopReason = '';
  const isAnthropic = config.provider === 'anthropic';
  const isOllama = config.provider === 'ollama';

  // Filter <think>…</think> blocks (Qwen3, DeepSeek-R1 chain-of-thought)
  let insideThink = false;
  let thinkBuffer = '';
  const filterThink = (text: string): string => {
    let result = '';
    const input = thinkBuffer + text;
    thinkBuffer = '';
    let i = 0;
    while (i < input.length) {
      if (insideThink) {
        const endIdx = input.indexOf('</think>', i);
        if (endIdx !== -1) {
          insideThink = false;
          thinkBuffer = '';
          i = endIdx + 8;
        } else {
          break; // still inside <think>, consume everything
        }
      } else {
        const startIdx = input.indexOf('<think>', i);
        if (startIdx !== -1) {
          result += input.slice(i, startIdx);
          insideThink = true;
          i = startIdx + 7;
        } else {
          // Check for partial "<think" at end of chunk
          let safe = input.length;
          for (let t = Math.max(i, input.length - 6); t < input.length; t++) {
            if ('<think>'.startsWith(input.slice(t))) {
              safe = t;
              break;
            }
          }
          result += input.slice(i, safe);
          thinkBuffer = input.slice(safe);
          break;
        }
      }
    }
    return result;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const text = decoder.decode(value, { stream: true });
      const lines = text.split('\n');

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;

        // Ollama native: raw JSON lines (no "data: " prefix)
        // OpenAI/LM Studio: SSE with "data: " prefix
        let data: string;
        if (trimmed.startsWith('data: ')) {
          data = trimmed.slice(6);
          if (data === '[DONE]') continue;
        } else if (isOllama) {
          data = trimmed;
        } else {
          continue;
        }

        let parsed: any;
        try {
          parsed = JSON.parse(data);
        } catch {
          continue; // Skip malformed JSON chunks
        }
        // Error event in the stream (credit exhausted, overload…): stop and report it
        const streamError = extractApiError(parsed);
        if (streamError) throw apiError(0, streamError);

        {
          let content: string | undefined;

          if (isAnthropic) {
            if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
              content = parsed.delta.text as string;
            }
            if (parsed.type === 'message_delta' && parsed.delta?.stop_reason) {
              stopReason = parsed.delta.stop_reason as string;
            }
          } else if (isOllama) {
            // Ollama native format: { message: { content }, done }
            content = extractTextContent(parsed.message?.content);
            if (parsed.done) stopReason = parsed.done_reason ?? 'stop';
          } else {
            // OpenAI / LM Studio / Mistral / Custom — delta.content may be a
            // string or an array of content parts (Mistral). Normalize both.
            content = extractTextContent(parsed.choices?.[0]?.delta?.content);
            const fr = parsed.choices?.[0]?.finish_reason as string | undefined;
            if (fr) stopReason = fr;
          }

          if (content) {
            const filtered = filterThink(content);
            if (filtered) {
              fullContent += filtered;
              onChunk(filtered);
            }
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  // Truncated response — model hit its token limit
  if (stopReason === 'max_tokens' || stopReason === 'length') {
    // Nothing written: the whole budget went to thinking (Claude 5+)
    if (!fullContent && config.provider === 'anthropic') throw new Error(THINKING_EXHAUSTED_ERROR);
    fullContent += TRUNCATED_HINT;
    onChunk(TRUNCATED_HINT);
  }

  // OpenAI reasoning models (o1, o3, gpt-5*) may consume all tokens for
  // internal chain-of-thought, producing no visible content.
  if (!fullContent && config.provider === 'openai') {
    throw new Error(
      'Le modele n\'a produit aucune reponse. S\'il s\'agit d\'un modele de raisonnement '
      + '(o1, o3, gpt-5-nano...), utilisez un modele standard (ex: gpt-4o).',
    );
  }

  return fullContent;
}

// ─── Non-streaming message (for NER) ────────────────────────

export async function sendMessageNonStreaming(
  config: SynapseConfig,
  messages: LLMMessage[],
  signal?: AbortSignal,
  jsonMode = false,
  outputFitted = false,
): Promise<string> {
  // WebLLM: no native JSON mode, route to Worker adapter
  if (config.provider === 'transformersjs') {
    const modelId = config.endpoint || config.model || TRANSFORMERSJS_MODELS[0];
    return transformersAdapter.generate(
      modelId, mergeSystemMessages(messages), config.maxTokens ?? 512,
      config.temperature ?? 0.7, () => {}, signal,
    );
  }

  assertRequestAllowed();
  checkMixedContent(config.endpoint);
  const headers = buildHeaders(config);
  const body = buildRequestBody(config, messages, false, jsonMode);
  const endpoint = resolveEndpoint(config);
  reportRequest({ model: config.model, bytes: body.length, streaming: false, remote: isRemoteEndpoint(config) });

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal,
    body,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const err = parseApiError(response.status, text);
    learnModelWindow(err, config);
    const fitted = outputFitted ? null : fittingMaxTokens(err, config);
    if (fitted) return sendMessageNonStreaming({ ...config, maxTokens: fitted }, messages, signal, jsonMode, true);
    throw err;
  }

  const json = await response.json();
  const bodyError = extractApiError(json);
  if (bodyError) throw apiError(response.status, bodyError);

  if (config.provider === 'anthropic') {
    const anthropicJson = json as { content?: { text?: string }[]; stop_reason?: string };
    let content = anthropicJson.content?.map((b) => b.text ?? '').join('') ?? '';
    if (anthropicJson.stop_reason === 'max_tokens') {
      if (!content) throw new Error(THINKING_EXHAUSTED_ERROR);
      content += TRUNCATED_HINT;
    }
    return content;
  }

  // Ollama native format: { message: { content }, done_reason }
  if (config.provider === 'ollama') {
    const ollamaJson = json as { message?: { content?: unknown }; done_reason?: string };
    return extractTextContent(ollamaJson.message?.content);
  }

  const openaiJson = json as {
    choices?: { message?: { content?: unknown }; finish_reason?: string }[];
    usage?: { completion_tokens_details?: { reasoning_tokens?: number } };
  };
  // Mistral may return message.content as an array of content parts.
  const content = extractTextContent(openaiJson.choices?.[0]?.message?.content);
  const finishReason = openaiJson.choices?.[0]?.finish_reason;
  const reasoningTokens = openaiJson.usage?.completion_tokens_details?.reasoning_tokens ?? 0;

  if (!content && finishReason === 'length' && reasoningTokens > 0) {
    throw new Error(
      `Le modele a utilise tous ses tokens pour le raisonnement interne (${reasoningTokens} tokens) `
      + `sans produire de reponse. Essayez un modele non-raisonnement (ex: gpt-4o) ou augmentez max_tokens.`,
    );
  }

  return content;
}

// ─── Tool calling (one model turn) ──────────────────────────

/** The model in the browser has no tool calling: the orchestrator falls back to JSON mode */
export function supportsToolCalling(config: Pick<SynapseConfig, 'provider'>): boolean {
  return config.provider !== 'transformersjs';
}

/**
 * One turn of a tool loop: sends the transcript and the tools, returns the
 * model's text and tool calls. Same checks as the other requests (write
 * lock, mixed content, window learned from errors, output fitted to vLLM's
 * window). `numCtx` fixes Ollama's window for a whole loop, so the model is
 * not reloaded (and its prompt cache lost) as the transcript grows.
 */
export async function sendToolTurn(
  config: SynapseConfig,
  messages: ToolTurnMessage[],
  tools: ToolSpec[],
  options: { signal?: AbortSignal; numCtx?: number } = {},
  outputFitted = false,
): Promise<ToolTurnResult> {
  if (!supportsToolCalling(config)) throw new Error('Tool calling unavailable for this provider');
  assertRequestAllowed();
  checkMixedContent(config.endpoint);

  const maxTokens = config.maxTokens ?? 4096;
  let numCtx: number | undefined;
  if (config.provider === 'ollama') {
    const sized = numCtxForChars(promptChars(messages, tools), maxTokens);
    numCtx = Math.max(options.numCtx ?? 0, sized.numCtx);
    if (sized.inputTokens >= numCtx) throw makeOllamaWindowError(sized.inputTokens, numCtx);
  }
  const isAnthropic = config.provider === 'anthropic';
  const body = JSON.stringify(buildToolRequest(config, messages, tools, {
    maxTokens,
    temperature: config.temperature,
    includeTemperature: isAnthropic ? anthropicSupportsTemperature(config.model) : config.provider !== 'openai',
    effort: config.reasoningEffort && supportsReasoningEffort(config) ? config.reasoningEffort : null,
    numCtx,
  }));
  reportRequest({ model: config.model, bytes: body.length, streaming: false, remote: isRemoteEndpoint(config) });

  const response = await fetch(resolveEndpoint(config), {
    method: 'POST',
    headers: buildHeaders(config),
    signal: options.signal,
    body,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const err = parseApiError(response.status, text);
    learnModelWindow(err, config);
    const fitted = outputFitted ? null : fittingMaxTokens(err, config);
    if (fitted) return sendToolTurn({ ...config, maxTokens: fitted }, messages, tools, options, true);
    throw err;
  }
  const json = await response.json();
  const bodyError = extractApiError(json);
  if (bodyError) throw apiError(response.status, bodyError);
  return parseToolResponse(config.provider, json);
}

// ─── Context format detection ────────────────────────────────

const JSON_CAPABLE_PATTERNS = [
  /gpt-4/i, /gpt-3\.5/i, /claude/i, /gemini/i, /command-r/i,
  /deepseek/i, /qwen.*72b/i, /llama.*70b/i, /mixtral.*8x/i,
  /mistral/i, /ministral/i, /magistral/i, /pixtral/i, /codestral/i,
];

export function guessContextFormat(model: string): ContextFormat {
  return JSON_CAPABLE_PATTERNS.some((p) => p.test(model)) ? 'json' : 'text';
}

// ─── Model discovery ────────────────────────────────────────

/** Static model list for providers that have a known catalog (no API call needed). */
export function getStaticModels(provider: SynapseProvider): string[] {
  if (provider === 'anthropic') return [...ANTHROPIC_MODELS_FALLBACK];
  if (provider === 'mistral') return [...MISTRAL_MODELS_FALLBACK];
  if (provider === 'transformersjs') return [...TRANSFORMERSJS_MODELS];
  return [];
}

// Used as the initial list and when the live /v1/models fetch fails.
// Keep latest/most capable at the top. Updated manually on release.
const MISTRAL_MODELS_FALLBACK = [
  'mistral-large-latest',
  'mistral-medium-latest',
  'mistral-small-latest',
  'magistral-medium-latest',
  'magistral-small-latest',
  'pixtral-large-latest',
  'ministral-8b-latest',
  'ministral-3b-latest',
  'codestral-latest',
  'open-mistral-nemo',
];

const TRANSFORMERSJS_MODELS = [
  'Llama-3.2-3B-Instruct-q4f16_1-MLC',         // ~2.3 GB VRAM, 3B  ★ recommended
  'Phi-3.5-mini-instruct-q4f16_1-MLC',         // ~3.7 GB VRAM, 3.8B
  'SmolLM2-1.7B-Instruct-q4f16_1-MLC',         // ~1.8 GB VRAM, 1.7B
  'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',         // ~1.6 GB VRAM, 1.5B
  'Llama-3.2-1B-Instruct-q4f16_1-MLC',         // ~879 MB VRAM, 1B
];

/**
 * Detect if a browser model is "small" (< 3B parameters).
 * Small models struggle with investigation Q&A — they tend to hallucinate
 * instead of sticking to the provided graph data.
 */
export function isSmallBrowserModel(modelId: string): boolean {
  // Extract parameter count from model name patterns like "1B", "1.5B", "1.7B", "0.5B"
  const match = modelId.match(/(\d+\.?\d*)\s*B/i);
  if (!match) return false;
  const params = parseFloat(match[1]);
  return params < 3;
}

// Used when the live /v1/models fetch fails (no key, offline, CORS, etc.).
// Keep latest family at the top. Updated manually on release.
const ANTHROPIC_MODELS_FALLBACK = [
  'claude-opus-4-7',
  'claude-sonnet-4-6',
  'claude-haiku-4-5-20251001',
  'claude-opus-4-6',
  'claude-opus-4-5-20251101',
  'claude-sonnet-4-5-20250929',
  'claude-opus-4-1-20250805',
  'claude-opus-4-20250514',
  'claude-sonnet-4-20250514',
  'claude-3-haiku-20240307',
];

export async function fetchModels(config: SynapseConfig): Promise<string[]> {
  // WebLLM: return static list (no server to query)
  if (config.provider === 'transformersjs') return [...TRANSFORMERSJS_MODELS];
  // A locked build offers the host's list when it gives one
  if (PROVIDERS_LOCKED) {
    const locked = getLockedProvider();
    if (locked && locked.models.length > 0) return [...locked.models];
  }
  assertRequestAllowed();

  if (config.provider !== 'anthropic') {
    checkMixedContent(config.endpoint);
  }
  try {
    // Anthropic: try live /v1/models, fall back to the static list
    // when the key is missing / the call fails (offline, CORS, 401, etc.).
    if (!PROVIDERS_LOCKED && config.provider === 'anthropic') {
      if (!config.apiKey) return [...ANTHROPIC_MODELS_FALLBACK];
      try {
        const res = await fetch('https://api.anthropic.com/v1/models?limit=1000', {
          headers: {
            'x-api-key': config.apiKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
        });
        if (!res.ok) return [...ANTHROPIC_MODELS_FALLBACK];
        const json = await res.json() as {
          data?: { id: string; created_at?: string }[];
        };
        const live = (json.data ?? [])
          // Sort by created_at desc when available so newest shows first.
          .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))
          .map((m) => m.id);
        return live.length > 0 ? live : [...ANTHROPIC_MODELS_FALLBACK];
      } catch {
        return [...ANTHROPIC_MODELS_FALLBACK];
      }
    }

    // Mistral: live /v1/models needs a key; fall back to the static list otherwise.
    if (config.provider === 'mistral' && !config.apiKey) {
      return [...MISTRAL_MODELS_FALLBACK];
    }

    if (config.provider === 'ollama') {
      const res = await fetch(`${getOllamaBase(config.endpoint)}/api/tags`);
      if (!res.ok) return [];
      const json = await res.json() as { models?: { name: string }[] };
      return json.models?.map((m) => m.name) ?? [];
    }

    // LM Studio, OpenAI, Custom — all use /v1/models
    const headers: Record<string, string> = {};
    if (config.apiKey) headers['Authorization'] = `Bearer ${config.apiKey}`;
    const res = await fetch(resolveModelsEndpoint(config.endpoint), { headers });
    if (!res.ok) return config.provider === 'mistral' ? [...MISTRAL_MODELS_FALLBACK] : [];
    const json = await res.json() as { data?: { id: string }[] };
    // Cache model capabilities for later use
    if (json.data) {
      for (const m of json.data) {
        const caps: ModelCapabilities = {};
        if ('context_length' in m && typeof (m as any).context_length === 'number') {
          caps.contextLength = (m as any).context_length;
        } else if ('max_model_len' in m && typeof (m as any).max_model_len === 'number') {
          // vLLM
          caps.contextLength = (m as any).max_model_len;
        }
        if ('max_completion_tokens' in m && typeof (m as any).max_completion_tokens === 'number') {
          caps.maxCompletionTokens = (m as any).max_completion_tokens;
        }
        if (caps.contextLength || caps.maxCompletionTokens) {
          _modelCapsCache.set(m.id, caps);
        }
      }
    }
    return json.data?.map((m) => m.id) ?? [];
  } catch {
    return [];
  }
}

// ─── Model capabilities cache ──────────────────────────────

const _modelCapsCache = new Map<string, ModelCapabilities>();

/** Get cached model capabilities (populated by fetchModels) */
export function getModelCapabilities(modelId: string): ModelCapabilities | undefined {
  return _modelCapsCache.get(modelId);
}

// ─── Input budget (model context window) ───────────────────

/** Window assumed when the server does not tell it — conservative for
 *  self-hosted servers: more, smaller requests, never too long ones. */
const DEFAULT_WINDOW: Record<SynapseProvider, number> = {
  ollama: 32768,
  lmstudio: 32768,
  custom: 32768,
  openai: 128000,
  mistral: 128000,
  anthropic: 200000,
  transformersjs: 4096,
};

/** Window of the large models: Claude with 1M (Opus / Sonnet 4.6+, Claude 5+),
 *  of which OneNeurone uses 400K, a cost ceiling on very large dossiers
 *  (beyond, the report goes section by section); GPT-5+, whose window is 400K. */
const LARGE_WINDOW = 400000;
function anthropicHasLargeWindow(model: string): boolean {
  return /claude-(opus|sonnet)-4-[6-9]/i.test(model) || anthropicThinksByDefault(model);
}

/** Room kept for the instructions, the chat template and tokenizer variance. */
const PROMPT_RESERVE = 3000;

/** Characters per token used to size requests: prudent (French text, varied tokenizers). */
export const CHARS_PER_TOKEN = 3;

const _windowLookups = new Set<string>();

/** Context window of the configured model, as the server announced it or as assumed. */
export function getModelWindow(config: SynapseConfig): number {
  if (config.provider === 'ollama') {
    // What OneNeurone asks Ollama for at most (see resolveNumCtx)
    return Math.max(MAX_NUM_CTX, (config.maxTokens ?? 4096) * 2);
  }
  const lockedWindow = PROVIDERS_LOCKED ? getLockedProvider()?.contextWindow : undefined;
  const large = (config.provider === 'anthropic' && anthropicHasLargeWindow(config.model))
    || (config.provider === 'openai' && openaiHasLargeWindow(config.model));
  const assumed = large
    ? LARGE_WINDOW
    : DEFAULT_WINDOW[config.provider] ?? DEFAULT_WINDOW.custom;
  return _modelCapsCache.get(config.model)?.contextLength ?? lockedWindow ?? assumed;
}

/** Tokens left for the data of a request: window − output budget − instructions. */
export function getInputTokenBudget(config: SynapseConfig, task: LLMTask): number {
  const output = withTaskBudget(config, task).maxTokens ?? 4096;
  return Math.max(2000, getModelWindow(config) - output - PROMPT_RESERVE);
}

/** Characters of data a request can carry, besides `otherChars` (instructions…). */
export function getInputCharBudget(config: SynapseConfig, task: LLMTask, otherChars = 0): number {
  return Math.max(4000, getInputTokenBudget(config, task) * CHARS_PER_TOKEN - otherChars);
}

/**
 * Asks OpenAI-compatible servers for their models once per session, to know
 * the model window (vLLM: max_model_len). Without it, a default is assumed.
 */
export async function ensureModelWindow(config: SynapseConfig): Promise<void> {
  if (!['custom', 'lmstudio', 'openai', 'mistral'].includes(config.provider)) return;
  if (_modelCapsCache.get(config.model)?.contextLength) return;
  const key = `${config.provider}|${config.endpoint}|${config.model}`;
  if (_windowLookups.has(key)) return;
  _windowLookups.add(key);
  await fetchModels(config);
}

/** The window a server gave in an error ("maximum context length is N"), kept for the next requests. */
function learnModelWindow(err: unknown, config: SynapseConfig): void {
  if (!(err instanceof ProviderError) || err.kind !== 'context' || !config.model) return;
  const m = err.detail.match(/maximum context length (?:is|of) (\d+)/i)
    ?? err.detail.match(/(\d+) maximum context length/i);
  if (!m) return;
  const caps = _modelCapsCache.get(config.model) ?? {};
  _modelCapsCache.set(config.model, { ...caps, contextLength: Number(m[1]) });
}

// ─── Defaults ───────────────────────────────────────────────

/** Locked build without the host's description: nothing usable, nothing sent */
const NO_PROVIDER: SynapseConfig = { provider: 'custom', endpoint: '', model: '', temperature: 0.3, maxTokens: 4096, contextFormat: 'text' };

export function getDefaultOllamaConfig(): SynapseConfig {
  if (PROVIDERS_LOCKED) return toLockedConfig(null) ?? NO_PROVIDER;
  return {
    provider: 'ollama',
    endpoint: 'http://localhost:11434/v1/chat/completions',
    model: 'llama3.1',
    temperature: 0.3,
    maxTokens: 4096,
    contextFormat: 'text',
  };
}

export function getDefaultConfig(provider: SynapseProvider): SynapseConfig {
  if (PROVIDERS_LOCKED) return toLockedConfig(null) ?? NO_PROVIDER;
  switch (provider) {
    case 'ollama':
      return getDefaultOllamaConfig();
    case 'lmstudio':
      return {
        provider: 'lmstudio',
        endpoint: 'http://localhost:1234/v1/chat/completions',
        model: '',
        temperature: 0.3,
        maxTokens: 4096,
        contextFormat: 'text',
      };
    case 'anthropic':
      return {
        provider: 'anthropic',
        endpoint: 'https://api.anthropic.com/v1/messages',
        model: 'claude-sonnet-4-5-20250929',
        apiKey: '',
        temperature: 0.3,
        maxTokens: 4096,
        contextFormat: 'json',
      };
    case 'openai':
      return {
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1/chat/completions',
        model: 'gpt-4o',
        apiKey: '',
        temperature: 0.3,
        maxTokens: 4096,
        contextFormat: 'json',
      };
    case 'mistral':
      return {
        provider: 'mistral',
        endpoint: 'https://api.mistral.ai/v1/chat/completions',
        model: 'mistral-large-latest',
        apiKey: '',
        temperature: 0.3,
        maxTokens: 4096,
        contextFormat: 'json',
      };
    case 'custom':
      return {
        provider: 'custom',
        endpoint: '',
        model: '',
        temperature: 0.3,
        maxTokens: 4096,
        contextFormat: 'text',
      };
    case 'transformersjs':
      return {
        provider: 'transformersjs',
        endpoint: TRANSFORMERSJS_MODELS[0],  // Llama-3.2-3B — minimum recommandé pour le dialogue
        model: TRANSFORMERSJS_MODELS[0],
        temperature: 0.7,
        maxTokens: 2048,
        contextFormat: 'browser',
      };
  }
}

/** Provider type served by a vendor API (key field, request concurrency).
 *  Not a privacy decision: where data goes is isRemoteEndpoint() in
 *  endpointLocality.ts, which looks at the address. */
export function isCloudProvider(provider: SynapseProvider): boolean {
  return provider === 'anthropic' || provider === 'openai' || provider === 'mistral' || provider === 'custom';
}
