// ─── GLiNER Web Worker ──────────────────────────────────────
//
// Runs ONNX GLiNER NER model off the main thread.
// Messages: init (load model), extract (run inference), terminate.

import { env } from '@xenova/transformers';
import { Gliner } from 'gliner';
import type { IEntityResult } from 'gliner';

// Prevent @xenova/transformers from re-downloading model ONNX files
env.allowLocalModels = false;

// Cache large .onnx files to prevent double download.
// Both @xenova/transformers and onnxruntime-web may fetch the same model.onnx.
const CACHE_NAME = 'oneneurone-gliner';
const _origFetch = self.fetch.bind(self);
(self as unknown as { fetch: typeof fetch }).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.endsWith('.onnx')) return _origFetch(input, init);

  try {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(url);
    if (cached) {
      console.debug('[glinerWorker] cache hit for', url);
      return cached;
    }
    console.debug('[glinerWorker] fetching + caching', url);
    const resp = await _origFetch(input, init);
    if (resp.ok) {
      // Clone before caching (cache.put consumes the body)
      await cache.put(url, resp.clone());
    }
    return resp;
  } catch {
    // Cache API unavailable — fall back to normal fetch
    return _origFetch(input, init);
  }
};

let gliner: Gliner | null = null;

interface InitMessage {
  type: 'init';
  modelPath: string;     // URL to .onnx file
  tokenizerPath: string; // HuggingFace repo ID
  wasmPaths: string;     // URL prefix for ONNX runtime WASM files
}

interface ExtractMessage {
  type: 'extract';
  texts: string[];
  labels: string[];
  threshold: number;
}

type WorkerMessage = InitMessage | ExtractMessage | { type: 'terminate' };

self.onmessage = async (event: MessageEvent<WorkerMessage>) => {
  const { type } = event.data;

  if (type === 'init') {
    try {
      self.postMessage({ type: 'status', status: 'loading' });
      const { modelPath, tokenizerPath, wasmPaths } = event.data as InitMessage;

      gliner = new Gliner({
        tokenizerPath,
        onnxSettings: {
          modelPath,
          executionProvider: 'wasm' as const,
          wasmPaths,
          multiThread: false,
        },
        maxWidth: 12,
      });
      await gliner.initialize();
      self.postMessage({ type: 'status', status: 'ready' });
    } catch (err) {
      self.postMessage({
        type: 'status',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (type === 'extract') {
    if (!gliner) {
      self.postMessage({ type: 'result', error: 'Model not initialized' });
      return;
    }
    try {
      const { texts, labels, threshold } = event.data as ExtractMessage;
      console.log('[glinerWorker] inference start', { texts: texts.length, labels, threshold });
      const results = await gliner.inference({
        texts,
        entities: labels,
        threshold,
        flatNer: true,
      });
      console.log('[glinerWorker] inference done', results);

      // Flatten: results is IEntityResult[][] (one array per input text)
      const spans: IEntityResult[] = results.flat();
      self.postMessage({ type: 'result', spans });
    } catch (err) {
      console.error('[glinerWorker] inference error', err);
      self.postMessage({
        type: 'result',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (type === 'terminate') {
    gliner = null;
    self.close();
  }
};
