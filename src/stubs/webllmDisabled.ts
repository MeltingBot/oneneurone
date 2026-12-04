// Replaces services/transformersAdapter in a build without in-browser models
// (ON_PROVIDERS=locked, see vite.config.plugin.ts): same exports, nothing
// loaded, nothing downloaded. Never imported directly.
const unavailable = () => Promise.reject(new Error('In-browser models are not part of this build'));

export const transformersAdapter = {
  onProgress(): void {},
  onStatus(): void {},
  removeCallbacks(): void {},
  detectDevice(): 'webgpu' { return 'webgpu'; },
  ensureLoaded: unavailable,
  generate: unavailable,
  terminate(): void {},
  isReady(): boolean { return false; },
  getLoadedModelId(): string | null { return null; },
  getDevice(): string | null { return null; },
  async deleteModelCache(): Promise<void> {},
  async listCachedModels(): Promise<string[]> { return []; },
  async listCachedModelGroups(): Promise<{ modelId: string; displayName: string; sizeBytes: number }[]> { return []; },
  async deleteModelFromAllCaches(): Promise<void> {},
};
