// ─── WebLLM Adapter ─────────────────────────────────────────
//
// Singleton managing the WebWorkerMLCEngine lifecycle for
// in-browser LLM inference via @mlc-ai/web-llm.
//
// Used by synapseService.ts when provider === 'transformersjs'.

import {
  CreateWebWorkerMLCEngine,
  deleteModelAllInfoInCache,
  hasModelInCache,
} from '@mlc-ai/web-llm';
import type {
  WebWorkerMLCEngine,
  InitProgressReport,
} from '@mlc-ai/web-llm';
import type { LLMMessage, TransformersProgressEvent, TransformersLoadingStatus } from '../types/neurone.ts';

type ProgressCallback = (event: TransformersProgressEvent) => void;
type StatusCallback = (status: TransformersLoadingStatus, error?: string) => void;

// Context window per MLC model family (conservative: match MLC compilation defaults)
const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  'Llama-3.2-1B':   4096,
  'Llama-3.2-3B':   8192,
  'Qwen2.5-0.5B':   4096,
  'Qwen2.5-1.5B':   8192,
  'SmolLM2-135M':   2048,
  'SmolLM2-360M':   4096,
  'SmolLM2-1.7B':   8192,
  'Phi-3.5-mini':   4096,
};
const DEFAULT_CONTEXT_WINDOW = 4096;

function getContextWindow(modelId: string | null): number {
  if (!modelId) return DEFAULT_CONTEXT_WINDOW;
  for (const [prefix, ctx] of Object.entries(MODEL_CONTEXT_WINDOWS)) {
    if (modelId.includes(prefix)) return ctx;
  }
  return DEFAULT_CONTEXT_WINDOW;
}
// Minimum tokens reserved for output even after truncation
const MIN_OUTPUT_TOKENS = 256;
// Rough token estimate: ~3.5 chars per token (French average — aligned
// with contextBuilderService.estimateTokens; slight overestimation is
// the safe direction for context-window fitting)
const estimateTokens = (text: string) => Math.ceil(text.length / 3.5);

/**
 * Trim text to the last complete sentence when generation was cut by token limit.
 * Looks for sentence-ending punctuation (. ! ? :) and trims after it.
 * If none found, returns the original text (partial is better than nothing).
 */
function trimToLastSentence(text: string): string {
  // Already ends with sentence punctuation (possibly followed by whitespace/quotes)
  if (/[.!?]\s*["»)]*\s*$/.test(text)) return text;

  // Find last sentence boundary: . ! ? followed by space or end
  const match = text.match(/^([\s\S]*[.!?])[\s"»)]/);
  if (match) return match[1];

  // Fallback: last . ! ? anywhere
  const lastDot = Math.max(text.lastIndexOf('.'), text.lastIndexOf('!'), text.lastIndexOf('?'));
  if (lastDot > text.length * 0.3) {
    // Only trim if we keep at least 30% of the text
    return text.slice(0, lastDot + 1);
  }

  return text;
}

class TransformersAdapter {
  private engine: WebWorkerMLCEngine | null = null;
  private loadedModelId: string | null = null;
  private loadingPromise: Promise<void> | null = null;
  private progressCallbacks: ProgressCallback[] = [];
  private statusCallbacks: StatusCallback[] = [];

  // ─── Callback registration ─────────────────────────────

  onProgress(cb: ProgressCallback): void {
    this.progressCallbacks.push(cb);
  }

  onStatus(cb: StatusCallback): void {
    this.statusCallbacks.push(cb);
  }

  removeCallbacks(): void {
    this.progressCallbacks = [];
    this.statusCallbacks = [];
  }

  // ─── Device detection ──────────────────────────────────

  detectDevice(): 'webgpu' {
    if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
      throw new Error('WebGPU is not available in this browser.');
    }
    return 'webgpu';
  }

  // ─── Worker lifecycle ──────────────────────────────────

  private createWorker(): Worker {
    return new Worker(
      new URL('../workers/transformersWorker.ts', import.meta.url),
      { type: 'module' },
    );
  }

  async ensureLoaded(modelId: string): Promise<void> {
    // Already loaded with the same model
    if (this.engine && this.loadedModelId === modelId) return;

    // Different model — terminate and restart
    if (this.engine && this.loadedModelId !== modelId) {
      this.terminate();
    }

    // Already loading
    if (this.loadingPromise) return this.loadingPromise;

    this.statusCallbacks.forEach((cb) => cb('loading'));

    this.loadingPromise = (async () => {
      try {
        const worker = this.createWorker();
        this.engine = await CreateWebWorkerMLCEngine(worker, modelId, {
          initProgressCallback: (report: InitProgressReport) => {
            this.progressCallbacks.forEach((cb) =>
              cb({
                progress: report.progress * 100,
                timeElapsed: report.timeElapsed,
                text: report.text,
              }),
            );
          },
        });
        this.loadedModelId = modelId;
        this.statusCallbacks.forEach((cb) => cb('ready'));
      } catch (err) {
        const msg = String(err);
        console.error('[TransformersAdapter] Model load error:', msg);
        this.statusCallbacks.forEach((cb) => cb('error', msg));
        this.engine = null;
        this.loadedModelId = null;
        throw err;
      }
    })();

    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  // ─── Context window management ────────────────────────

  /**
   * Truncate messages to fit within the model's context window.
   * Priority: system prompt > last user message > recent history.
   * Returns { messages, maxTokens } with adjusted output budget.
   */
  private fitToContextWindow(
    messages: LLMMessage[],
    requestedMaxTokens: number,
  ): { messages: LLMMessage[]; maxTokens: number } {
    const contextWindow = getContextWindow(this.loadedModelId);

    // Separate system from conversation
    const system = messages.find((m) => m.role === 'system');
    const conversation = messages.filter((m) => m.role !== 'system');

    // Start with system + last user message (minimum viable prompt)
    let inputTokens = system ? estimateTokens(system.content) : 0;
    const lastMsg = conversation[conversation.length - 1];
    if (lastMsg) inputTokens += estimateTokens(lastMsg.content);

    // If system prompt alone is too large, truncate it
    const maxInputBudget = contextWindow - MIN_OUTPUT_TOKENS;
    if (system && inputTokens > maxInputBudget) {
      const lastMsgTokens = lastMsg ? estimateTokens(lastMsg.content) : 0;
      const systemBudget = maxInputBudget - lastMsgTokens;
      const maxChars = Math.max(systemBudget * 4, 400); // at least 100 tokens
      const truncated: LLMMessage = {
        ...system,
        content: system.content.slice(0, maxChars) + '\n[contexte tronque]',
      };
      const result = lastMsg ? [truncated, lastMsg] : [truncated];
      const finalInput = result.reduce((s, m) => s + estimateTokens(m.content), 0);
      return {
        messages: result,
        maxTokens: Math.max(contextWindow - finalInput, MIN_OUTPUT_TOKENS),
      };
    }

    // Add conversation messages from most recent, skip if over budget.
    // Hard cap: max 4 history messages (2 exchanges) — small models can't
    // usefully leverage long history and it eats into prefill time.
    const MAX_HISTORY = 4;
    const kept: LLMMessage[] = [];
    let budget = maxInputBudget - inputTokens;
    // Walk backwards from second-to-last (last is already included)
    for (let i = conversation.length - 2; i >= 0 && kept.length < MAX_HISTORY; i--) {
      const tokens = estimateTokens(conversation[i].content);
      if (tokens > budget) break; // stop at first message that doesn't fit
      kept.unshift(conversation[i]);
      budget -= tokens;
    }

    const result: LLMMessage[] = [];
    if (system) result.push(system);
    result.push(...kept);
    if (lastMsg) result.push(lastMsg);

    const finalInput = result.reduce((s, m) => s + estimateTokens(m.content), 0);
    const adjustedMaxTokens = Math.min(
      requestedMaxTokens,
      Math.max(contextWindow - finalInput, MIN_OUTPUT_TOKENS),
    );

    return { messages: result, maxTokens: adjustedMaxTokens };
  }

  // ─── Generation ────────────────────────────────────────

  async generate(
    modelId: string,
    messages: LLMMessage[],
    maxTokens: number,
    temperature: number,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    await this.ensureLoaded(modelId);

    if (!this.engine) {
      throw new Error('WebLLM engine not loaded');
    }

    if (signal?.aborted) return '';

    // Fit messages to context window
    const fitted = this.fitToContextWindow(messages, maxTokens);

    // Set up abort listener
    const onAbort = () => {
      this.engine?.interruptGenerate();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const chunks = await this.engine.chat.completions.create({
        messages: fitted.messages.map((m) => ({ role: m.role as 'system' | 'user' | 'assistant', content: m.content })),
        temperature,
        max_tokens: fitted.maxTokens,
        stream: true,
      });

      let fullText = '';
      let finishReason: string | null = null;
      for await (const chunk of chunks) {
        const choice = chunk.choices?.[0];
        const delta = choice?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          fullText += delta;
          onChunk(delta);
        }
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
      }

      // If stopped by token limit, trim to last complete sentence
      if (finishReason === 'length' && fullText.length > 0) {
        fullText = trimToLastSentence(fullText);
      }

      return fullText;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  // ─── Cleanup ───────────────────────────────────────────

  terminate(): void {
    if (this.engine) {
      try {
        (this.engine as { worker?: { terminate?: () => void } }).worker?.terminate?.();
      } catch { /* ignore */ }
      this.engine = null;
    }
    this.loadedModelId = null;
    this.loadingPromise = null;
  }

  isReady(modelId: string): boolean {
    return this.loadedModelId === modelId && this.engine !== null;
  }

  getLoadedModelId(): string | null {
    return this.loadedModelId;
  }

  getDevice(): string | null {
    // WebLLM always uses WebGPU
    return this.engine ? 'WebGPU' : null;
  }

  // ─── Cache management ──────────────────────────────────

  async deleteModelCache(modelId: string): Promise<void> {
    // If this model is currently loaded, terminate first
    if (this.loadedModelId === modelId) {
      this.terminate();
    }
    await deleteModelAllInfoInCache(modelId);
  }

  /** Check which models from a list are present in browser cache. */
  async listCachedModels(knownModels: string[]): Promise<string[]> {
    const cached: string[] = [];
    for (const modelId of knownModels) {
      try {
        if (await hasModelInCache(modelId)) {
          cached.push(modelId);
        }
      } catch { /* ignore check errors */ }
    }
    return cached;
  }

  /**
   * Extract a model identifier from a cached URL.
   * HuggingFace pattern: https://huggingface.co/{org}/{model}/resolve/main/{file}
   * Returns the "{org}/{model}" part, or null for non-model URLs (WASM runtime, etc.).
   */
  private extractModelFromUrl(url: string): string | null {
    try {
      const u = new URL(url);
      // HuggingFace repos: /org/model/resolve/...
      const hfMatch = u.pathname.match(/^\/([^/]+\/[^/]+)\/resolve\//);
      if (hfMatch) return hfMatch[1];
      // Fallback: URL path contains a known MLC model ID pattern (e.g. SmolLM2-360M-Instruct-q4f16_1-MLC)
      const mlcMatch = u.pathname.match(/([A-Za-z][\w.-]+-(?:q\d+f\d+_\d+|q\d+f\d+)-MLC)/);
      if (mlcMatch) return mlcMatch[1];
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Derive a short display name from a model identifier.
   * "mlc-ai/SmolLM2-360M-Instruct-q4f16_1-MLC" → "SmolLM2-360M-Instruct (q4f16)"
   */
  private modelDisplayName(modelId: string): string {
    // Strip org prefix (e.g. "mlc-ai/")
    const name = modelId.includes('/') ? modelId.split('/').pop()! : modelId;
    // Strip MLC quantization suffix for cleaner display
    const clean = name.replace(/-MLC$/, '');
    // Extract quant tag: q4f16_1 → q4f16
    const quantMatch = clean.match(/-q(\d+f\d+)(?:_\d+)?$/);
    if (quantMatch) {
      const base = clean.replace(/-q\d+f\d+(?:_\d+)?$/, '');
      return `${base} (${quantMatch[1]})`;
    }
    return clean;
  }

  /**
   * Scan browser Cache Storage and group cached data by model.
   * Returns per-model entries with display name and total size.
   */
  async listCachedModelGroups(): Promise<{ modelId: string; displayName: string; sizeBytes: number }[]> {
    if (typeof caches === 'undefined') return [];
    try {
      const keys = await caches.keys();
      const modelSizes = new Map<string, number>();

      for (const key of keys) {
        if (!key.startsWith('webllm') && !key.includes('mlc') && !key.includes('MLC')) continue;
        try {
          const cache = await caches.open(key);
          const requests = await cache.keys();
          for (const req of requests) {
            try {
              const modelId = this.extractModelFromUrl(req.url);
              if (!modelId) continue;

              const resp = await cache.match(req);
              if (!resp) continue;

              let size = 0;
              const cl = resp.headers.get('content-length');
              if (cl) {
                size = parseInt(cl, 10);
              } else {
                const blob = await resp.blob();
                size = blob.size;
              }
              modelSizes.set(modelId, (modelSizes.get(modelId) || 0) + size);
            } catch { /* skip unreadable entries */ }
          }
        } catch { /* skip unopenable caches */ }
      }

      return Array.from(modelSizes.entries())
        .map(([modelId, sizeBytes]) => ({
          modelId,
          displayName: this.modelDisplayName(modelId),
          sizeBytes,
        }))
        .sort((a, b) => b.sizeBytes - a.sizeBytes);
    } catch {
      return [];
    }
  }

  /**
   * Delete all cached data for a given model across all cache buckets.
   * Terminates the engine if the model is currently loaded.
   */
  async deleteModelFromAllCaches(modelId: string): Promise<void> {
    // Terminate if this model is loaded
    if (this.loadedModelId && (this.loadedModelId === modelId || this.loadedModelId.includes(modelId) || modelId.includes(this.loadedModelId))) {
      this.terminate();
    }

    if (typeof caches === 'undefined') return;

    const keys = await caches.keys();
    for (const key of keys) {
      if (!key.startsWith('webllm') && !key.includes('mlc') && !key.includes('MLC')) continue;
      try {
        const cache = await caches.open(key);
        const requests = await cache.keys();
        let deleted = 0;
        for (const req of requests) {
          if (req.url.includes(modelId) || (modelId.includes('/') && req.url.includes(modelId.split('/').pop()!))) {
            await cache.delete(req);
            deleted++;
          }
        }
        // If the cache is now empty, remove it entirely
        if (deleted > 0) {
          const remaining = await cache.keys();
          if (remaining.length === 0) {
            await caches.delete(key);
          }
        }
      } catch { /* skip */ }
    }

    // Also try web-llm's own deletion (may use a different model ID format)
    try {
      const mlcId = modelId.includes('/') ? modelId.split('/').pop()! : modelId;
      await deleteModelAllInfoInCache(mlcId);
    } catch { /* ignore */ }
  }
}

export const transformersAdapter = new TransformersAdapter();
