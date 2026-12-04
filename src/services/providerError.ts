// ─── Provider errors ────────────────────────────────────────
//
// Errors returned by an LLM server, typed so callers can tell a request
// that is too long for the model (context window exceeded) from other failures.

import { getServiceT } from './promptsLibrary.ts';

export type ProviderErrorKind = 'context' | 'request' | 'other';

export class ProviderError extends Error {
  readonly status: number;
  readonly kind: ProviderErrorKind;
  /** Message as sent by the server */
  readonly detail: string;

  constructor(message: string, status: number, kind: ProviderErrorKind, detail: string) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.kind = kind;
    this.detail = detail;
  }
}

// Wording of the main servers: OpenAI, vLLM, Anthropic, llama.cpp,
// LM Studio, Mistral, Gemini (OpenAI-compatible).
const CONTEXT_OVERFLOW = new RegExp([
  'context[_ -]?(length|window|size|limit)',
  'maximum context',
  'max_model_len',
  'maximum model length',
  'prompt is too long',
  'too large for model',
  'too many tokens',
  'input token count',
  'exceeds? (the )?(available |maximum )?(context|token limit|number of tokens)',
  'longer than the maximum',
].join('|'), 'i');

const MAX_DETAIL = 300;

function shorten(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_DETAIL ? flat.slice(0, MAX_DETAIL) + '…' : flat;
}

/**
 * Builds the error for a failed request.
 * @param status HTTP status, 0 for an error event inside a stream
 * @param detail server message, raw
 * @param explained clearer wording for known cases (credit, quota…), or detail
 */
export function makeProviderError(status: number, detail: string, explained = detail): ProviderError {
  const t = getServiceT();
  const raw = shorten(detail || (status ? `HTTP ${status}` : ''));

  if (status === 413 || (status !== 429 && CONTEXT_OVERFLOW.test(detail))) {
    return new ProviderError(
      `${t('err_context_overflow')}\n${t('err_server_detail', { detail: raw })}`,
      status, 'context', detail,
    );
  }
  // Known case (credit, quota, overload): its own wording says it all
  if (explained !== detail) {
    return new ProviderError(shorten(explained), status, 'other', detail);
  }
  if (status === 400 || status === 422) {
    return new ProviderError(
      `${t('err_request_rejected', { status })}\n${t('err_server_detail', { detail: shorten(explained) || raw })}`,
      status, 'request', detail,
    );
  }
  return new ProviderError(shorten(explained) || raw, status, 'other', detail);
}

/**
 * Request too long for the context window OneNeurone gives Ollama (num_ctx):
 * Ollama would silently drop its beginning, so it is not sent.
 */
export function makeOllamaWindowError(inputTokens: number, window: number): ProviderError {
  const t = getServiceT();
  const detail = `estimated ${inputTokens} tokens > num_ctx ${window}`;
  return new ProviderError(
    `${t('err_context_overflow')}\n${t('err_ollama_window', { input: inputTokens, window })}`,
    0, 'context', detail,
  );
}

export function isContextOverflow(err: unknown): boolean {
  return err instanceof ProviderError && err.kind === 'context';
}

export function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
