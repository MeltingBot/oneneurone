// ─── WebLLM Web Worker ──────────────────────────────────────
//
// Runs MLC-compiled LLM inference off the main thread.
// All logic is handled by WebWorkerMLCEngineHandler — the main
// thread communicates via CreateWebWorkerMLCEngine.

import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg: MessageEvent) => {
  handler.onmessage(msg);
};
