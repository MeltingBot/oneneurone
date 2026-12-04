// ─── Tool calling: request and response shapes per provider ─
//
// Pure translation between OneNeurone's transcript of a tool loop and the
// wire format of each provider (OpenAI-compatible, Anthropic, Ollama).
// No fetch, no store: synapseService.sendToolTurn sends what this builds.

import type { SynapseConfig } from '../types/neurone.ts';

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  /** Provider's call id (generated when the provider gives none, e.g. Ollama) */
  id: string;
  name: string;
  /** Parsed arguments; `null` when the model wrote invalid JSON (see rawArguments) */
  arguments: Record<string, unknown> | null;
  rawArguments: string;
}

export type ToolTurnMessage =
  | { role: 'system'; content: string; cache?: boolean }
  | { role: 'user'; content: string }
  | {
    role: 'assistant';
    content: string;
    toolCalls?: ToolCall[];
    /** Anthropic content blocks, replayed unchanged (thinking blocks must be) */
    providerBlocks?: unknown[];
  }
  | { role: 'tool'; toolCallId: string; name: string; content: string; isError?: boolean };

export interface ToolTurnResult {
  text: string;
  toolCalls: ToolCall[];
  /** tool_calls: the model wants tool results; end: final answer; length: output budget exhausted */
  stop: 'tool_calls' | 'end' | 'length';
  /** Reasoning text when the server returns it separately (vLLM, Ollama `thinking`) */
  reasoning?: string;
  providerBlocks?: unknown[];
}

export interface ToolRequestOptions {
  temperature?: number;
  maxTokens: number;
  /** Ollama only: context window to allocate */
  numCtx?: number;
  includeTemperature: boolean;
  /** Anthropic `output_config.effort`, OpenAI `reasoning_effort` */
  effort?: string | null;
}

// ─── Requests ──────────────────────────────────────────────

export function buildToolRequest(
  config: Pick<SynapseConfig, 'provider' | 'model'>,
  messages: ToolTurnMessage[],
  tools: ToolSpec[],
  opts: ToolRequestOptions,
): Record<string, unknown> {
  if (config.provider === 'anthropic') return anthropicRequest(config.model, messages, tools, opts);
  if (config.provider === 'ollama') return ollamaRequest(config.model, messages, tools, opts);
  return openaiRequest(config.provider, config.model, messages, tools, opts);
}

/** System messages merged into one leading message, stable blocks first */
function systemText(messages: ToolTurnMessage[]): string {
  return messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
}

function openaiTools(tools: ToolSpec[]) {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

function openaiRequest(
  provider: string,
  model: string,
  messages: ToolTurnMessage[],
  tools: ToolSpec[],
  opts: ToolRequestOptions,
): Record<string, unknown> {
  const out: Record<string, unknown>[] = [];
  const system = systemText(messages);
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.content || (m.toolCalls?.length ? null : ''),
        ...(m.toolCalls?.length && {
          tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.rawArguments } })),
        }),
      });
    } else {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    }
  }
  const isOpenAI = provider === 'openai';
  return {
    model,
    messages: out,
    ...(tools.length > 0 && { tools: openaiTools(tools), tool_choice: 'auto' }),
    ...(opts.includeTemperature && opts.temperature != null && { temperature: opts.temperature }),
    [isOpenAI ? 'max_completion_tokens' : 'max_tokens']: opts.maxTokens,
    ...(isOpenAI && opts.effort && { reasoning_effort: opts.effort }),
    stream: false,
  };
}

function ollamaRequest(
  model: string,
  messages: ToolTurnMessage[],
  tools: ToolSpec[],
  opts: ToolRequestOptions,
): Record<string, unknown> {
  const out: Record<string, unknown>[] = [];
  const system = systemText(messages);
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.content,
        ...(m.toolCalls?.length && {
          tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments ?? {} } })),
        }),
      });
    } else {
      out.push({ role: 'tool', tool_name: m.name, content: m.content });
    }
  }
  return {
    model,
    messages: out,
    ...(tools.length > 0 && { tools: openaiTools(tools) }),
    stream: false,
    options: {
      ...(opts.temperature != null && { temperature: opts.temperature }),
      num_predict: opts.maxTokens,
      ...(opts.numCtx && { num_ctx: opts.numCtx }),
    },
    keep_alive: '5m',
  };
}

function anthropicRequest(
  model: string,
  messages: ToolTurnMessage[],
  tools: ToolSpec[],
  opts: ToolRequestOptions,
): Record<string, unknown> {
  const system = messages
    .filter((m): m is Extract<ToolTurnMessage, { role: 'system' }> => m.role === 'system')
    .map((m) => ({ type: 'text', text: m.content, ...(m.cache && { cache_control: { type: 'ephemeral' } }) }));
  const out: { role: 'user' | 'assistant'; content: unknown }[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      pushUserBlocks(out, [{ type: 'text', text: m.content }]);
    } else if (m.role === 'assistant') {
      const blocks = m.providerBlocks ?? [
        ...(m.content ? [{ type: 'text', text: m.content }] : []),
        ...(m.toolCalls ?? []).map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments ?? {} })),
      ];
      out.push({ role: 'assistant', content: blocks });
    } else {
      // Consecutive tool results share one user turn, as Anthropic requires
      pushUserBlocks(out, [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError && { is_error: true }) }]);
    }
  }
  // Tools come first in the prompt: a breakpoint on the last one caches them all
  const toolDefs = tools.map((t, i) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
    ...(i === tools.length - 1 && { cache_control: { type: 'ephemeral' } }),
  }));
  return {
    model,
    max_tokens: opts.maxTokens,
    ...(opts.effort && { output_config: { effort: opts.effort } }),
    ...(system.length > 0 && { system }),
    ...(toolDefs.length > 0 && { tools: toolDefs }),
    messages: out,
    stream: false,
    ...(opts.includeTemperature && opts.temperature != null && { temperature: opts.temperature }),
  };
}

function pushUserBlocks(out: { role: 'user' | 'assistant'; content: unknown }[], blocks: unknown[]): void {
  const last = out[out.length - 1];
  if (last?.role === 'user' && Array.isArray(last.content)) (last.content as unknown[]).push(...blocks);
  else out.push({ role: 'user', content: blocks });
}

// ─── Responses ─────────────────────────────────────────────

function parseArguments(raw: unknown): { args: Record<string, unknown> | null; text: string } {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { args: raw as Record<string, unknown>, text: JSON.stringify(raw) };
  }
  const text = typeof raw === 'string' ? raw : '';
  if (!text.trim()) return { args: {}, text: '{}' };
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { args: parsed as Record<string, unknown>, text }
      : { args: null, text };
  } catch {
    return { args: null, text };
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p: any) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text ?? '' : '')).join('');
  }
  return '';
}

export function parseToolResponse(provider: string, json: any): ToolTurnResult {
  if (provider === 'anthropic') {
    const blocks: any[] = Array.isArray(json?.content) ? json.content : [];
    const toolCalls: ToolCall[] = blocks.filter((b) => b?.type === 'tool_use').map((b) => {
      const { args, text } = parseArguments(b.input);
      return { id: String(b.id), name: String(b.name), arguments: args, rawArguments: text };
    });
    const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('');
    const reasoning = blocks.filter((b) => b?.type === 'thinking').map((b) => b.thinking ?? '').join('') || undefined;
    const stop = json?.stop_reason === 'max_tokens' ? 'length' : toolCalls.length > 0 ? 'tool_calls' : 'end';
    return { text, toolCalls, stop, reasoning, providerBlocks: blocks };
  }

  if (provider === 'ollama') {
    const msg = json?.message ?? {};
    const toolCalls: ToolCall[] = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map((c: any, i: number) => {
      const { args, text } = parseArguments(c?.function?.arguments);
      return { id: String(c?.id ?? `call_${i + 1}`), name: String(c?.function?.name ?? ''), arguments: args, rawArguments: text };
    });
    const stop = json?.done_reason === 'length' ? 'length' : toolCalls.length > 0 ? 'tool_calls' : 'end';
    return { text: textOf(msg.content), toolCalls, stop, reasoning: typeof msg.thinking === 'string' && msg.thinking ? msg.thinking : undefined };
  }

  const choice = json?.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const toolCalls: ToolCall[] = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map((c: any, i: number) => {
    const { args, text } = parseArguments(c?.function?.arguments);
    return { id: String(c?.id ?? `call_${i + 1}`), name: String(c?.function?.name ?? ''), arguments: args, rawArguments: text };
  });
  const reasoningText = msg.reasoning_content ?? msg.reasoning;
  // Some servers answer finish_reason "stop" with tool calls: the calls decide
  const stop = choice.finish_reason === 'length' ? 'length' : toolCalls.length > 0 ? 'tool_calls' : 'end';
  return {
    text: textOf(msg.content),
    toolCalls,
    stop,
    reasoning: typeof reasoningText === 'string' && reasoningText ? reasoningText : undefined,
  };
}

/** Characters of a request's prompt (messages and tools), to size Ollama's window */
export function promptChars(messages: ToolTurnMessage[], tools: ToolSpec[]): number {
  let n = JSON.stringify(tools).length;
  for (const m of messages) {
    n += m.content.length;
    if (m.role === 'assistant') for (const c of m.toolCalls ?? []) n += c.rawArguments.length + c.name.length;
  }
  return n;
}
