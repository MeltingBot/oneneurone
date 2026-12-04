// ─── GLiNER Adapter ─────────────────────────────────────────
//
// Singleton managing the GLiNER ONNX Web Worker lifecycle for
// local NER inference. Used by glinerService.ts.

import type { GLiNERSpan, GLiNERStatus } from '../types/neurone.ts';

type StatusCallback = (status: GLiNERStatus, error?: string) => void;
type ProgressCallback = (percent: number, label: string) => void;

// modelPath: direct URL to ONNX file (for onnxruntime-web InferenceSession)
const DEFAULT_MODEL_PATH =
  'https://huggingface.co/onnx-community/gliner_small-v2.1/resolve/main/onnx/model.onnx';
// tokenizerPath: HuggingFace repo ID (for @xenova/transformers AutoTokenizer)
const DEFAULT_TOKENIZER_PATH = 'onnx-community/gliner_small-v2.1';
// wasmPaths: URL prefix for onnxruntime-web WASM files (configurable for air-gap)
const DEFAULT_WASM_PATHS = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';

class GLiNERAdapter {
  private worker: Worker | null = null;
  private status: GLiNERStatus = 'idle';
  private loadingPromise: Promise<void> | null = null;
  private statusCallbacks: StatusCallback[] = [];
  private progressCallbacks: ProgressCallback[] = [];

  // ─── Callback registration ─────────────────────────────

  onStatus(cb: StatusCallback): void {
    this.statusCallbacks.push(cb);
  }

  onProgress(cb: ProgressCallback): void {
    this.progressCallbacks.push(cb);
  }

  removeCallbacks(): void {
    this.statusCallbacks = [];
    this.progressCallbacks = [];
  }

  private setStatus(status: GLiNERStatus, error?: string): void {
    this.status = status;
    this.statusCallbacks.forEach((cb) => cb(status, error));
  }

  getStatus(): GLiNERStatus {
    return this.status;
  }

  isReady(): boolean {
    return this.status === 'ready' && this.worker !== null;
  }

  // ─── Worker lifecycle ──────────────────────────────────

  private createWorker(): Worker {
    return new Worker(
      new URL('../workers/glinerWorker.ts', import.meta.url),
      { type: 'module' },
    );
  }

  async ensureLoaded(
    modelPath?: string,
    tokenizerPath?: string,
    wasmPaths?: string,
  ): Promise<void> {
    if (this.status === 'ready' && this.worker) return;
    if (this.loadingPromise) return this.loadingPromise;

    this.setStatus('loading');

    this.loadingPromise = new Promise<void>((resolve, reject) => {
      try {
        this.worker = this.createWorker();
      } catch (err) {
        this.setStatus('error', String(err));
        this.loadingPromise = null;
        reject(err);
        return;
      }

      const onMessage = (event: MessageEvent) => {
        const { type: msgType, status: workerStatus, error, percent, label } = event.data;
        if (msgType === 'progress') {
          console.debug(`[neurone] GLiNER progress: ${label} ${percent}%`);
          this.progressCallbacks.forEach((cb) => cb(percent, label));
        } else if (msgType === 'status') {
          if (workerStatus === 'ready') {
            console.info('[neurone] GLiNER model loaded and ready');
            this.setStatus('ready');
            resolve();
          } else if (workerStatus === 'error') {
            this.setStatus('error', error);
            reject(new Error(error ?? 'GLiNER init failed'));
          }
        }
      };

      const onError = (err: ErrorEvent) => {
        this.setStatus('error', err.message);
        reject(new Error(err.message));
      };

      this.worker.addEventListener('message', onMessage);
      this.worker.addEventListener('error', onError);

      this.worker.postMessage({
        type: 'init',
        modelPath: modelPath ?? DEFAULT_MODEL_PATH,
        tokenizerPath: tokenizerPath ?? DEFAULT_TOKENIZER_PATH,
        wasmPaths: wasmPaths ?? DEFAULT_WASM_PATHS,
      });
    });

    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  // ─── Extraction ────────────────────────────────────────

  async extract(
    texts: string[],
    labels: string[],
    threshold = 0.5,
  ): Promise<GLiNERSpan[]> {
    if (!this.worker || this.status !== 'ready') {
      throw new Error('GLiNER model not loaded');
    }

    return new Promise<GLiNERSpan[]>((resolve, reject) => {
      const onMessage = (event: MessageEvent) => {
        const { type: msgType, spans, error } = event.data;
        // Only handle 'result' messages — ignore progress/status
        if (msgType !== 'result') return;
        this.worker?.removeEventListener('message', onMessage);
        if (error) {
          reject(new Error(error));
        } else {
          const mapped: GLiNERSpan[] = (spans ?? []).map((s: Record<string, unknown>) => ({
            text: String(s.spanText ?? s.text ?? ''),
            label: String(s.label ?? ''),
            score: Number(s.score ?? 0),
            start: Number(s.start ?? 0),
            end: Number(s.end ?? 0),
          }));
          resolve(mapped);
        }
      };
      this.worker!.addEventListener('message', onMessage);
      this.worker!.postMessage({ type: 'extract', texts, labels, threshold });
    });
  }

  // ─── Cleanup ───────────────────────────────────────────

  terminate(): void {
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'terminate' });
        this.worker.terminate();
      } catch { /* ignore */ }
      this.worker = null;
    }
    this.status = 'idle';
    this.loadingPromise = null;
  }
}

export const glinerAdapter = new GLiNERAdapter();
