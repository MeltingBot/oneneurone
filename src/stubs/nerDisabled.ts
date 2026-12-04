// Replaces services/glinerAdapter and services/glinerService in a build
// without local entity recognition (ON_PROVIDERS=locked, see
// vite.config.plugin.ts): same exports, never ready, nothing downloaded.
// Entity extraction keeps working through the model; it only loses the hints.
import type { GLiNERConfig, GLiNERSpan, GLiNERStatus } from '../types/neurone.ts';

export const glinerAdapter = {
  onStatus(): void {},
  onProgress(): void {},
  removeCallbacks(): void {},
  getStatus(): GLiNERStatus { return 'idle'; },
  isReady(): boolean { return false; },
  ensureLoaded: (): Promise<void> => Promise.reject(new Error('Local entity recognition is not part of this build')),
  async extract(): Promise<GLiNERSpan[]> { return []; },
  terminate(): void {},
};

export const GLINER_DEFAULTS: GLiNERConfig = {
  enabled: false,
  modelPath: '',
  tokenizerPath: '',
  threshold: 0.5,
};

export async function glinerPreExtract(): Promise<{ spans: GLiNERSpan[]; timingMs: number }> {
  return { spans: [], timingMs: 0 };
}

export function formatGLiNERHints(): string {
  return '';
}

export async function initGLiNER(): Promise<void> {}

export function terminateGLiNER(): void {}

export function isGLiNERReady(): boolean {
  return false;
}
