// ─── Extraction Service ─────────────────────────────────────
//
// Entity extraction from element notes and asset text.
// Sends aggregated text to LLM with NER prompt, parses results,
// detects duplicates against existing graph elements.

// pdf.js legacy build: the modern one calls recent built-ins
// (Map.prototype.getOrInsertComputed...) without polyfilling them and throws
// in browsers that lack them.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { getHostAPI } from '../hostAPI.ts';
import { isContextOverflow } from './providerError.ts';
import { resolveTypeTag } from '../utils/tagResolver.ts';
import { appendSources, sourcePart, GENERIC_SOURCE } from '../utils/sourceAnchors.ts';
import { withPassages, type PassageContext } from './passageService.ts';
import { fitLabelDimensions } from '../utils/labelSize.ts';
import { sendMessageNonStreaming, withTaskBudget, isCloudProvider } from './synapseService.ts';
import { getPrompt } from './promptsLibrary.ts';
import { wrapDocumentText, neutralizeInjection } from './promptGuardService.ts';
import { glinerPreExtract, formatGLiNERHints, isGLiNERReady } from './glinerService.ts';
import type { Confidence, LinkDirection, PropertyType } from 'zeroneurone-app/src/types/index.ts';
import { sanitizeText, desanitizeText, buildSanitizeMap, extendSanitizeMapWithText } from './sanitizationService.ts';
import {
  MAX_DOCX_FILE_SIZE,
  MAX_DOCX_DECOMPRESSED_SIZE,
  MAX_DOCX_ENTRIES,
  MAX_DOCX_SINGLE_FILE_SIZE,
  MAX_DOCX_COMPRESSION_RATIO,
  DocxSizeLimitError,
} from '../constants/limits.ts';
import type {
  SynapseConfig,
  SanitizeMap,
  SanitizationMode,
  GraphContext,
  GLiNERSpan,
  LLMMessage,
  ExtractedEntity,
  ExtractedRelationship,
  ExtractedEvent,
  ExtractedGeo,
  ExtractionSource,
} from '../types/neurone.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

// ─── File text reading (PDF/TXT drop) ────────────────────────

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const MAX_PDF_PAGES = 10;

export async function readFileText(file: File): Promise<{
  filename: string;
  content: string;
  isScanned?: boolean;
  /** Set when only part of the document was read (PDF page cap) — the caller must tell the user. */
  truncated?: { read: number; total: number };
}> {
  if (file.size > MAX_FILE_SIZE) {
    throw new Error(`File too large: ${(file.size / 1024 / 1024).toFixed(1)} MB (max ${MAX_FILE_SIZE / 1024 / 1024} MB)`);
  }

  const ext = file.name.split('.').pop()?.toLowerCase();

  if (ext === 'jpg' || ext === 'jpeg' || ext === 'png' || ext === 'webp' || ext === 'gif' || ext === 'bmp') {
    // Image — no text layer, route to vision OCR
    return { filename: file.name, content: '', isScanned: true };
  }

  if (ext === 'pdf') {
    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
    const pdf = await loadingTask.promise;
    const textParts: string[] = [];
    const maxPages = Math.min(pdf.numPages, MAX_PDF_PAGES);

    for (let i = 1; i <= maxPages; i++) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      const pageText = textContent.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ');
      if (pageText.trim()) {
        textParts.push(pageText);
      }
    }

    if (textParts.length === 0) {
      // Scanned PDF — no text layer, signal to caller for OCR fallback
      return { filename: file.name, content: '', isScanned: true };
    }
    return {
      filename: file.name,
      content: textParts.join('\n\n'),
      ...(pdf.numPages > maxPages ? { truncated: { read: maxPages, total: pdf.numPages } } : {}),
    };
  }

  if (ext === 'txt' || ext === 'md' || ext === 'csv') {
    const content = await file.text();
    if (!content.trim()) {
      throw new Error('File is empty');
    }
    return { filename: file.name, content };
  }

  if (ext === 'docx') {
    if (file.size > MAX_DOCX_FILE_SIZE) {
      throw new DocxSizeLimitError(
        `Le fichier dépasse la taille maximale autorisée (${MAX_DOCX_FILE_SIZE / 1024 / 1024} Mo)`,
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const JSZip = (await import('jszip')).default;
    const zip = await JSZip.loadAsync(arrayBuffer);

    const entries = Object.keys(zip.files);
    if (entries.length > MAX_DOCX_ENTRIES) {
      throw new DocxSizeLimitError(
        `Trop de fichiers dans l'archive (${entries.length} > ${MAX_DOCX_ENTRIES})`,
      );
    }

    // Verify decompressed sizes before extracting document.xml
    let totalDecompressed = 0;
    for (const name of entries) {
      const zipEntry = zip.files[name];
      if (zipEntry.dir) continue;
      const buf = await zipEntry.async('arraybuffer');

      if (buf.byteLength > MAX_DOCX_SINGLE_FILE_SIZE) {
        throw new DocxSizeLimitError(
          `Fichier interne trop volumineux : ${name} (${(buf.byteLength / 1024 / 1024).toFixed(1)} Mo)`,
        );
      }

      totalDecompressed += buf.byteLength;
      if (totalDecompressed > MAX_DOCX_DECOMPRESSED_SIZE) {
        throw new DocxSizeLimitError(
          `Taille décompressée totale dépasse ${MAX_DOCX_DECOMPRESSED_SIZE / 1024 / 1024} Mo`,
        );
      }
    }

    const ratio = totalDecompressed / arrayBuffer.byteLength;
    if (ratio > MAX_DOCX_COMPRESSION_RATIO) {
      throw new DocxSizeLimitError(
        `Ratio de compression suspect (${ratio.toFixed(0)}x > ${MAX_DOCX_COMPRESSION_RATIO}x)`,
      );
    }

    const docXml = zip.file('word/document.xml');
    if (!docXml) {
      throw new Error('Invalid DOCX: missing word/document.xml');
    }
    const xml = await docXml.async('string');
    // Extract text from <w:t> tags, add newlines for paragraphs
    const content = xml
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!content) {
      throw new Error('DOCX file contains no text');
    }
    return { filename: file.name, content };
  }

  throw new Error(`Unsupported file type: .${ext}`);
}

// ─── PDF page rendering for vision OCR ──────────────────────

const OCR_PAGE_WIDTH = 1500; // px — good OCR quality, reasonable token cost

export async function renderPdfPagesToBase64(file: File): Promise<string[]> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;
  const maxPages = Math.min(pdf.numPages, MAX_PDF_PAGES);
  const results: string[] = [];

  for (let i = 1; i <= maxPages; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale: 1 });
    const scale = OCR_PAGE_WIDTH / viewport.width;
    const scaledViewport = page.getViewport({ scale });

    const canvas = new OffscreenCanvas(
      Math.round(scaledViewport.width),
      Math.round(scaledViewport.height),
    );
    const ctx = canvas.getContext('2d')!;

    // pdfjs-dist RenderParameters requires `canvas` in newer versions
    await page.render({
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport: scaledViewport,
      canvas: canvas as unknown as HTMLCanvasElement,
    } as any).promise;

    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    const dataUri = await blobToDataUri(blob);
    results.push(dataUri);
  }

  return results;
}

const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'];

function isImageFile(file: { name?: string; type?: string }): boolean {
  if (file.type?.startsWith('image/')) return true;
  const ext = file.name?.split('.').pop()?.toLowerCase();
  return !!ext && IMAGE_EXTENSIONS.includes(ext);
}

/** Render a file (PDF or single image) to base64 data URIs ready for vision OCR. */
export async function renderFileToImages(file: File): Promise<string[]> {
  if (isImageFile(file)) {
    return [await blobToDataUri(file)];
  }
  return renderPdfPagesToBase64(file);
}

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// ─── Vision OCR via LLM ─────────────────────────────────────

export async function ocrWithVision(
  config: SynapseConfig,
  images: string[],
  signal?: AbortSignal,
): Promise<string> {
  const systemPrompt = getPrompt('ocr');
  const messages: LLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: 'Extrais le texte de ce document.', images },
  ];

  return sendMessageNonStreaming(withTaskBudget(config, 'ocr'), messages, signal);
}

// ─── Text aggregation ───────────────────────────────────────

export function aggregateTexts(elementIds: string[]): ExtractionSource {
  const store = getHostAPI().stores.useDossierStore.getState();
  const texts: ExtractionSource['texts'] = [];
  const assetsWithoutText: NonNullable<ExtractionSource['assetsWithoutText']> = [];
  const elementsById = new Map<string, any>(store.elements.map((e: any) => [e.id, e]));
  const assetsById = new Map<string, any>(store.assets.map((a: any) => [a.id, a]));

  for (const id of elementIds) {
    const el = elementsById.get(id);
    if (!el) continue;

    if (el.notes?.trim()) {
      texts.push({ elementLabel: el.label, content: el.notes, sourceKey: el.id });
    }

    for (const assetId of el.assetIds) {
      const asset = assetsById.get(assetId);
      if (!asset) continue;
      if (asset.extractedText?.trim()) {
        texts.push({
          elementLabel: `${el.label} (${asset.filename})`,
          content: asset.extractedText,
          sourceKey: asset.hash || asset.id,
        });
      } else {
        assetsWithoutText.push({
          elementLabel: el.label,
          filename: asset.filename,
          assetId: asset.id,
        });
      }
    }
  }

  return {
    elementIds,
    texts,
    ...(assetsWithoutText.length > 0 ? { assetsWithoutText } : {}),
  };
}

// ─── Document classification (pass 1) ────────────────────────

const CLASSIFY_EXCERPT_LENGTH = 1500;
const VALID_DOC_TYPES = ['pv_judiciaire', 'rapport_soc', 'article_presse', 'rapport_enquete', 'document_corporate', 'enquete_sinistre', 'enquete_privee', 'autre'];

async function classifyDocument(
  config: SynapseConfig,
  text: string,
  signal?: AbortSignal,
  sanitizeMap?: SanitizeMap | null,
): Promise<{ type: string; summary: string }> {
  try {
    let excerpt = text.slice(0, CLASSIFY_EXCERPT_LENGTH);
    if (sanitizeMap) excerpt = sanitizeText(excerpt, sanitizeMap);
    const systemPrompt = getPrompt('classify');
    const messages: LLMMessage[] = [
      // Static prompt, identical across every classification — worth a cache breakpoint.
      { role: 'system', content: systemPrompt, cache: true },
      { role: 'user', content: wrapDocumentText(neutralizeInjection(excerpt)) + '\n\nClassifie ce document.' },
    ];
    const response = await sendMessageNonStreaming(withTaskBudget(config, 'classify'), messages, signal, true);

    const parsed = parseClassifyResponse(response);
    if (parsed && VALID_DOC_TYPES.includes(parsed.type)) {
      return { type: parsed.type, summary: String(parsed.summary ?? '') };
    }
    return { type: 'autre', summary: '' };
  } catch (err) {
    // A cancelled extraction must not silently degrade into a generic-prompt run.
    if (err instanceof Error && err.name === 'AbortError') throw err;
    // The extraction itself would hit the same limit: report it now
    if (isContextOverflow(err)) throw err;
    console.warn('[neurone] Classification failed — falling back to generic NER prompt:', err);
    return { type: 'autre', summary: '' };
  }
}

function parseClassifyResponse(response: string): { type: string; summary: string } | null {
  try {
    const parsed = JSON.parse(response);
    if (parsed && typeof parsed.type === 'string') return parsed;
  } catch { /* continue */ }
  // Try extracting JSON from response
  const match = response.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      if (parsed && typeof parsed.type === 'string') return parsed;
    } catch { /* continue */ }
  }
  // Truncated by the 256-token budget (long summary) — recover the type at least
  const first = response.indexOf('{');
  if (first !== -1) {
    try {
      const parsed = JSON.parse(repairTruncatedJson(stripJsonComments(response.slice(first))));
      if (parsed && typeof parsed.type === 'string') return parsed;
    } catch { /* continue */ }
  }
  return null;
}

// ─── Null sanitization (small LLMs emit null despite instructions) ──

/** Returns true if a value is null, undefined, "null", "none", or empty. */
function isNullish(v: unknown): boolean {
  if (v == null) return true;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    return s === '' || s === 'null' || s === 'none' || s === 'n/a' || s === 'undefined';
  }
  return false;
}

/** Returns true if a date string contains placeholder characters (XXXX, XX). */
function isPlaceholderDate(d: string): boolean {
  return /X{2,}/.test(d);
}

/** Shared by entity and relationship parsing — several NER prompts (ner-enquete,
 *  ner-corporate, ner-sinistre, ner-presse) attach `properties` (Montant, Devise,
 *  Pourcentage...) to relationships, not just entities. */
function parseExtractedProperties(raw: unknown, ds: (s: string) => string): ExtractedEntity['properties'] {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const cleaned = (raw as Record<string, unknown>[])
    .filter((p) => !isNullish(p.key) && !isNullish(p.value))
    .map((p) => ({
      key: String(p.key),
      value: ds(String(p.value)),
      ...(p.type && !isNullish(p.type) ? { type: String(p.type) } : {}),
    }));
  return cleaned.length > 0 ? cleaned : undefined;
}

// ─── Prompt selection by document type ────────────────────────

const DOC_TYPE_TO_PROMPT: Record<string, string> = {
  pv_judiciaire: 'ner-judiciaire',
  rapport_soc: 'ner-soc',
  article_presse: 'ner-presse',
  rapport_enquete: 'ner-enquete',
  document_corporate: 'ner-corporate',
  enquete_sinistre: 'ner-sinistre',
  enquete_privee: 'ner-enquete-privee',
};

// ─── Entity grounding validation ─────────────────────────────

/**
 * Validate extracted entities against source text.
 * Entities not traceable in the source get reduced confidence (cap at 30)
 * to signal potential LLM fabrication. Doesn't remove — analyst decides.
 */
function validateAgainstSource(
  entities: ExtractedEntity[],
  sourceText: string,
): ExtractedEntity[] {
  const normalizedSource = sourceText.toLowerCase();

  return entities.map((entity) => {
    const name = entity.name.toLowerCase();

    // Direct substring match
    if (normalizedSource.includes(name)) return entity;

    // Try significant words (>= 4 chars) — at least one must appear
    const words = name.split(/\s+/).filter((w) => w.length >= 4);
    if (words.length === 0) return entity; // very short name, can't validate
    const found = words.some((w) => normalizedSource.includes(w));
    if (found) return entity;

    // No trace in source text — cap confidence at 30 (speculative)
    return {
      ...entity,
      confidence: Math.min(entity.confidence, 30),
      context: entity.context
        ? `${entity.context} [non trouve dans le texte source]`
        : '[non trouve dans le texte source]',
    };
  });
}

// ─── Entity extraction via LLM (pass 2) ─────────────────────

/** Joins source texts exactly as sent to the LLM — shared so the sanitize-preview, the sanitize-map builder and the actual request never drift apart. */
export function aggregateSourceText(source: ExtractionSource): string {
  return source.texts
    .map((t) => `[Source: ${t.elementLabel}]\n${t.content}`)
    .join('\n\n---\n\n');
}

// ─── Chunking for large documents ────────────────────────────
//
// A single request carrying a 60-page report produces more JSON than any
// output budget allows, so the response comes back truncated and only
// repairTruncatedJson saves a partial result. Splitting the document keeps
// each request inside the budget. Same idea as coherenceService's chunking.

/** Below this the document goes out in one request — unchanged behaviour. */
const NER_CHUNK_THRESHOLD = 20_000;
/** Target chunk size in characters (~4k input tokens). */
const NER_CHUNK_SIZE = 14_000;
/** Repeated tail so an entity straddling a boundary is still seen whole once. */
const NER_CHUNK_OVERLAP = 300;
const SOURCE_SEPARATOR = '\n\n---\n\n';

/** Split one source's text at paragraph boundaries into pieces of at most NER_CHUNK_SIZE. */
function splitLongText(text: string): string[] {
  if (text.length <= NER_CHUNK_SIZE) return [text];
  const chunks: string[] = [];
  let pos = 0;
  while (pos < text.length) {
    let end = Math.min(pos + NER_CHUNK_SIZE, text.length);
    if (end < text.length) {
      const window = text.slice(pos, end);
      // Prefer a paragraph break, then a line break, then a sentence end
      const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf('. '));
      if (cut > NER_CHUNK_SIZE * 0.5) end = pos + cut;
    }
    chunks.push(text.slice(pos, end));
    if (end >= text.length) break;
    pos = Math.max(end - NER_CHUNK_OVERLAP, pos + 1);
  }
  return chunks;
}

/**
 * Split the aggregated document into LLM-sized chunks, cutting at source
 * boundaries first so a chunk stays a coherent document fragment.
 * Returns a single chunk for normal-sized documents.
 */
export function splitSourceTextForNer(text: string): string[] {
  if (text.length <= NER_CHUNK_THRESHOLD) return [text];
  const chunks: string[] = [];
  let current = '';
  for (const part of text.split(SOURCE_SEPARATOR)) {
    for (const piece of splitLongText(part)) {
      if (current && current.length + piece.length + SOURCE_SEPARATOR.length > NER_CHUNK_SIZE) {
        chunks.push(current);
        current = piece;
      } else {
        current = current ? current + SOURCE_SEPARATOR + piece : piece;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Run an async mapper over items with a bounded number of requests in flight. */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  // One failure aborts the whole extraction, so the remaining workers must stop
  // pulling from the queue — otherwise they keep firing (and billing) requests
  // whose results are already discarded.
  let failed = false;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function buildNerUserContent(textForLLM: string, hints: string): string {
  return wrapDocumentText(neutralizeInjection(textForLLM))
    + (hints ? '\n\n' + hints : '')
    + '\n\nExtrais les entites, proprietes, evenements et relations du texte fourni.'
    + '\n\nIMPORTANT:'
    + '\n- Le JSON de sortie DOIT contenir les 3 tableaux : "entities", "relationships" ET "events"'
    + '\n- Pour chaque paire d\'entites, cherche systematiquement une relation. Chaque entite doit avoir au moins une relation.'
    + '\n- Extrais TOUS les evenements dates.'
    + '\n- N\'oublie PAS les relationships et events — ils sont aussi importants que les entities.';
}

const GLINER_TIMEOUT_MS = 60_000;

function withGlinerTimeout<T>(p: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.then((v) => { clearTimeout(timer); return v; }),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => { console.warn('[neurone] GLiNER timeout after', GLINER_TIMEOUT_MS, 'ms — continuing without hints'); resolve(null); }, GLINER_TIMEOUT_MS);
    }),
  ]);
}

type GLiNERResult = { spans: GLiNERSpan[]; timingMs: number };

async function runGliner(text: string, docType: string, threshold?: number): Promise<GLiNERResult | null> {
  if (!isGLiNERReady()) return null;
  try {
    const r = await withGlinerTimeout(glinerPreExtract(text, docType, threshold !== undefined ? { threshold } : undefined));
    if (r) console.info('[neurone] GLiNER pre-pass OK:', r.spans.length, 'spans in', r.timingMs, 'ms');
    return r;
  } catch (err) {
    console.error('[neurone] GLiNER pre-pass FAILED:', err);
    return null;
  }
}

// For sanitization, missing a name is worse than a false positive — scan at a
// lower confidence than the user's extraction-quality threshold (which optimizes
// for precision, not recall). Doesn't guarantee full recall (no NER model does,
// e.g. a surname in an unusual administrative field can still score near zero),
// but catches meaningfully more than the default 0.5 cutoff.
const SANITIZATION_GLINER_THRESHOLD = 0.3;

export interface ExtractionSanitizePrep {
  map: SanitizeMap;
  /** GLiNER spans already computed for this document — reused by extractEntities so the local model doesn't run twice. `null` if GLiNER is unavailable/failed. */
  glinerResult: GLiNERResult | null;
}

/**
 * Builds the sanitize map for a cloud extraction and extends it with PII
 * found directly in `source` (inline email/phone/IBAN patterns, plus local
 * NER spans when GLiNER is enabled) — the graph-derived map alone only
 * knows entities already in the investigation, so a document not yet
 * imported would otherwise reach the cloud LLM unredacted. Must be called
 * (and its result reused) before ANY request goes out for this document —
 * including the classification pass — and before showing a privacy preview,
 * so the user sees exactly what will be sent.
 */
export async function prepareExtractionSanitizeMap(
  graphContext: GraphContext,
  mode: SanitizationMode,
  source: ExtractionSource,
): Promise<ExtractionSanitizePrep> {
  const map = buildSanitizeMap(graphContext, mode);
  const aggregatedText = aggregateSourceText(source);
  // 'sanitization' is a privacy-complete label superset (adresse, telephone, IBAN...)
  // — document type isn't known yet, and the generic 'autre' NER labels used later
  // for extraction hints omit those categories entirely.
  const glinerResult = await runGliner(aggregatedText, 'sanitization', SANITIZATION_GLINER_THRESHOLD);
  extendSanitizeMapWithText(map, aggregatedText, glinerResult?.spans ?? []);
  return { map, glinerResult };
}

export interface ExtractEntitiesOptions {
  /** Called as each chunk of a large document completes. Single-request extractions report (0,1) then (1,1). */
  onChunkProgress?: (done: number, total: number) => void;
}

export async function extractEntities(
  config: SynapseConfig,
  source: ExtractionSource,
  signal?: AbortSignal,
  sanitizeMap?: SanitizeMap | null,
  /** GLiNER spans already computed by prepareExtractionSanitizeMap — pass `undefined` (not called) to let this function run its own classify+GLiNER pass in parallel, as when no sanitization is needed. */
  precomputedGliner?: GLiNERResult | null,
  options?: ExtractEntitiesOptions,
): Promise<{ entities: ExtractedEntity[]; relationships: ExtractedRelationship[]; events: ExtractedEvent[]; documentType?: string }> {
  const aggregatedText = aggregateSourceText(source);

  const ds = sanitizeMap ? (t: string) => desanitizeText(t, sanitizeMap) : (t: string) => t;

  console.info('[neurone] GLiNER ready?', isGLiNERReady(), '| text length:', aggregatedText.length);

  let classification: { type: string; summary: string };
  let glinerResult: GLiNERResult | null;
  if (precomputedGliner !== undefined) {
    // Sanitization pre-pass already ran GLiNER (or attempted to) — reuse it, classify now.
    glinerResult = precomputedGliner;
    classification = await classifyDocument(config, aggregatedText, signal, sanitizeMap);
  } else {
    // No sanitization pre-pass (local provider, or cloud without sanitization) — classify + GLiNER in parallel, original fast path.
    const classifyPromise = classifyDocument(config, aggregatedText, signal, sanitizeMap);
    const glinerPromise = runGliner(aggregatedText, 'autre');
    [classification, glinerResult] = await Promise.all([classifyPromise, glinerPromise]);
  }
  console.info('[neurone] GLiNER result:', glinerResult);

  // Re-run GLiNER with correct doc type labels if different from 'autre'
  let glinerSpans: GLiNERSpan[] = [];
  if (glinerResult) {
    glinerSpans = glinerResult.spans;
    console.info(`[neurone] GLiNER pre-pass: ${glinerResult.spans.length} spans in ${glinerResult.timingMs}ms`);
    console.table(glinerResult.spans.map((s) => ({ text: s.text, label: s.label, score: s.score.toFixed(3) })));
  } else if (isGLiNERReady() && classification.type !== 'autre') {
    // Retry with correct doc type labels
    try {
      const retry = await withGlinerTimeout(glinerPreExtract(aggregatedText, classification.type));
      if (!retry) throw new Error('timeout');
      // Rare double-timeout case (first pre-pass and this retry both raced GLiNER):
      // extend the map so the hints below don't reintroduce these names in clear text.
      if (sanitizeMap) extendSanitizeMapWithText(sanitizeMap, '', retry.spans);
      glinerSpans = retry.spans;
      console.info(`[neurone] GLiNER retry: ${retry.spans.length} spans in ${retry.timingMs}ms`);
      console.table(retry.spans.map((s) => ({ text: s.text, label: s.label, score: s.score.toFixed(3) })));
    } catch (err) {
      console.warn('[neurone] GLiNER retry failed:', err);
    }
  }

  // Build list of existing graph elements for LLM matching
  const existingElements: any[] = getHostAPI().stores.useDossierStore.getState().elements
    .filter((e: any) => !e.isGroup && !e.isAnnotation);
  let existingElementsList = '';
  if (existingElements.length > 0) {
    const lines = existingElements.slice(0, 200).map((e: any) => {
      const tags = (e.tags ?? []).join(', ');
      return `- "${e.label}"${tags ? ` (${tags})` : ''}`;
    });
    existingElementsList = 'Voici les elements deja presents dans le graphe d\'investigation :\n\n'
      + lines.join('\n')
      + (existingElements.length > 200 ? `\n\n(${existingElements.length - 200} elements supplementaires non affiches)` : '');
  } else {
    existingElementsList = 'Le graphe est vide — aucun element existant.';
  }

  // Pass 2: NER with type-specific prompt (fallback to generic 'ner').
  // Two system blocks: the type-specific instructions are identical across every
  // extraction of that type (cache breakpoint), the graph element list changes
  // with the investigation and stays outside the cached prefix.
  const promptName = DOC_TYPE_TO_PROMPT[classification.type] ?? 'ner';
  const systemPrompt = getPrompt(promptName);
  const matchingBlock = getPrompt('ner-matching', { EXISTING_ELEMENTS: existingElementsList });

  // Sanitization already reflects this document's own content when sanitizeMap
  // comes from prepareExtractionSanitizeMap — see that function for why.
  const chunks = splitSourceTextForNer(aggregatedText);
  // Local backends serve one request at a time anyway; parallelism only helps in the cloud.
  const concurrency = chunks.length > 1 && isCloudProvider(config.provider) ? 3 : 1;
  if (chunks.length > 1) {
    console.info(`[neurone] Document split into ${chunks.length} chunks (${aggregatedText.length} chars), concurrency ${concurrency}`);
  }

  const nerConfig = withTaskBudget(config, 'ner');
  let completed = 0;
  options?.onChunkProgress?.(0, chunks.length);

  const responses = await mapWithConcurrency(chunks, concurrency, async (chunk) => {
    const chunkForLLM = sanitizeMap ? sanitizeText(chunk, sanitizeMap) : chunk;
    // Only hint at spans actually present in this chunk — whole-document hints
    // would invite the model to invent entities it can't see.
    let hints = formatGLiNERHints(glinerSpans.filter((s) => chunk.includes(s.text)));
    // Hint text quotes raw spans from the document — sanitize it too, otherwise
    // names already redacted from the chunk would leak back in via the hints.
    if (sanitizeMap && hints) hints = sanitizeText(hints, sanitizeMap);

    const messages: LLMMessage[] = [
      { role: 'system', content: systemPrompt, cache: true },
      { role: 'system', content: matchingBlock },
      { role: 'user', content: buildNerUserContent(chunkForLLM, hints) },
    ];
    const response = await sendMessageNonStreaming(nerConfig, messages, signal, true);
    options?.onChunkProgress?.(++completed, chunks.length);
    return response;
  });

  const parsed: Record<string, unknown[]> = { entities: [], relationships: [], events: [] };
  for (const response of responses) {
    const chunkParsed = parseExtractionResponse(response);
    for (const key of ['entities', 'relationships', 'events'] as const) {
      const arr = chunkParsed[key];
      if (Array.isArray(arr)) parsed[key].push(...arr);
    }
  }

  const rawEntities = (parsed.entities ?? []) as Record<string, unknown>[];
  const entities: ExtractedEntity[] = rawEntities
    .filter((e) => !isNullish(e.name ?? e.id ?? e.label))
    .map((e) => {
      const entity: ExtractedEntity = {
        id: getHostAPI().generateUUID(),
        name: ds(String(e.name ?? e.id ?? e.label)),
        type: String(e.type ?? 'autre'),
        confidence: normalizeConfidence(Number(e.confidence ?? e.score) || 50),
        context: ds(String(e.context ?? '')),
        status: 'pending' as const,
      };
      const entityProps = parseExtractedProperties(e.properties, ds);
      if (entityProps) entity.properties = entityProps;
      if (!isNullish(e.date)) {
        const dateStr = String(e.date);
        if (!isPlaceholderDate(dateStr)) entity.date = dateStr;
      }
      if (isValidGeo(e.geo)) entity.geo = e.geo;
      // LLM-suggested match with existing graph element
      if (!isNullish(e.suggested_match)) {
        entity.suggestedMatch = ds(String(e.suggested_match));
      }
      return entity;
    });

  // Deduplicate entities by name (keep highest confidence, merge properties)
  const entityMap = new Map<string, ExtractedEntity>();
  for (const entity of entities) {
    const key = entity.name.toLowerCase();
    const existing = entityMap.get(key);
    if (!existing) {
      entityMap.set(key, entity);
    } else {
      // Keep highest confidence
      if (entity.confidence > existing.confidence) {
        existing.confidence = entity.confidence;
      }
      // Merge properties
      if (entity.properties) {
        const existingKeys = new Set((existing.properties ?? []).map((p) => p.key));
        const newProps = entity.properties.filter((p) => !existingKeys.has(p.key));
        if (newProps.length > 0) {
          existing.properties = [...(existing.properties ?? []), ...newProps];
        }
      }
      // Keep date if missing
      if (!existing.date && entity.date) existing.date = entity.date;
      if (!existing.geo && entity.geo) existing.geo = entity.geo;
    }
  }
  const dedupedEntities = Array.from(entityMap.values());

  const rawRelationships = (parsed.relationships ?? []) as Record<string, unknown>[];
  const parsedRelationships: ExtractedRelationship[] = rawRelationships
    .filter((r) => !isNullish(r.fromEntity ?? r.from ?? r.source_id ?? r.source) && !isNullish(r.toEntity ?? r.to ?? r.target_id ?? r.target))
    .map((r) => {
      const rel: ExtractedRelationship = {
        fromEntity: ds(String(r.fromEntity ?? r.from ?? r.source_id ?? r.source)),
        toEntity: ds(String(r.toEntity ?? r.to ?? r.target_id ?? r.target)),
        type: ds(String(r.type ?? r.relation_type ?? r.label ?? '')),
        confidence: normalizeConfidence(Number(r.confidence) || 50),
      };
      if (!isNullish(r.date)) {
        const dateStr = String(r.date);
        if (!isPlaceholderDate(dateStr)) rel.date = dateStr;
      }
      if (!isNullish(r.direction)) rel.direction = String(r.direction);
      const relProps = parseExtractedProperties(r.properties, ds);
      if (relProps) rel.properties = relProps;
      return rel;
    });

  const relationships = dedupeRelationships(parsedRelationships);

  const rawEvents = (parsed.events ?? []) as Record<string, unknown>[];
  const parsedEvents: ExtractedEvent[] = rawEvents.flatMap((ev) => {
    // Some LLMs return "entities": ["A","B"] instead of "entity": "A"
    // Expand into one event per entity, or use first entity
    const entityNames: string[] = !isNullish(ev.entity)
      ? [ds(String(ev.entity))]
      : Array.isArray(ev.entities)
        ? (ev.entities as unknown[]).filter((e) => !isNullish(e)).map((e) => ds(String(e)))
        : [];
    // If no entity specified, use a generic placeholder so the event is still captured
    if (entityNames.length === 0) entityNames.push('(événement)');

    // label may be missing — fall back to description
    const label = ds(String(ev.label ?? ev.description ?? ''));
    const description = !isNullish(ev.description) ? ds(String(ev.description)) : undefined;
    const dateStr = isNullish(ev.date) || isPlaceholderDate(String(ev.date)) ? '' : String(ev.date);

    return entityNames.map((entityName) => {
      const event: ExtractedEvent = { entity: entityName, date: dateStr, label };
      if (!isNullish(ev.dateEnd) && !isPlaceholderDate(String(ev.dateEnd))) event.dateEnd = String(ev.dateEnd);
      if (ev.ongoing === true) event.ongoing = true;
      if (description) event.description = description;
      if (isValidGeo(ev.geo)) event.geo = ev.geo;
      return event;
    });
  });

  // Single-request extractions keep their exact prior output — chunk overlap is
  // the only source of duplicate events, and there is none with one chunk.
  const events = chunks.length > 1 ? dedupeEvents(parsedEvents) : parsedEvents;

  // Validate entities against source text (detect LLM fabrication)
  const validatedEntities = validateAgainstSource(dedupedEntities, aggregatedText);

  return { entities: validatedEntities, relationships, events, documentType: classification.type };
}

// ─── Relationship / event deduplication ─────────────────────
//
// Overlapping chunks and repetitive models both restate the same facts.
// Merge on identity, keeping the strongest confidence and any extra detail.

function dedupeRelationships(items: ExtractedRelationship[]): ExtractedRelationship[] {
  const byKey = new Map<string, ExtractedRelationship>();
  for (const rel of items) {
    const key = `${normalizeLabel(rel.fromEntity)}|${normalizeLabel(rel.toEntity)}|${normalizeLabel(rel.type)}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, rel);
      continue;
    }
    if (rel.confidence > existing.confidence) existing.confidence = rel.confidence;
    if (!existing.date && rel.date) existing.date = rel.date;
    if (!existing.direction && rel.direction) existing.direction = rel.direction;
    if (rel.properties) {
      const known = new Set((existing.properties ?? []).map((p) => p.key));
      const extra = rel.properties.filter((p) => !known.has(p.key));
      if (extra.length > 0) existing.properties = [...(existing.properties ?? []), ...extra];
    }
  }
  return Array.from(byKey.values());
}

/**
 * Only runs when the document was chunked. Two events can legitimately share
 * entity, date and label and differ only in their description (two transfers on
 * the same day), so the description is part of the identity — this collapses the
 * overlap between adjacent chunks, not distinct facts.
 */
function dedupeEvents(items: ExtractedEvent[]): ExtractedEvent[] {
  const byKey = new Map<string, ExtractedEvent>();
  for (const ev of items) {
    const key = [
      normalizeLabel(ev.entity),
      ev.date,
      ev.dateEnd ?? '',
      normalizeLabel(ev.label),
      normalizeLabel(ev.description ?? ''),
    ].join('|');
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, ev);
      continue;
    }
    if (!existing.geo && ev.geo) existing.geo = ev.geo;
  }
  return Array.from(byKey.values());
}

// ─── Geo validation ─────────────────────────────────────────

function isValidGeo(geo: unknown): geo is ExtractedGeo {
  if (!geo || typeof geo !== 'object') return false;
  const g = geo as Record<string, unknown>;
  return typeof g.lat === 'number' && typeof g.lng === 'number'
    && Math.abs(g.lat) <= 90 && Math.abs(g.lng) <= 180;
}

// ─── JSON response parsing ──────────────────────────────────

/**
 * Strip JS-style `//` comments that some LLMs insert in JSON output.
 * Walks the text tracking string state — a regex would also eat the tail of any
 * URL value ("https://example.com/x" → "https:").
 */
function stripJsonComments(text: string): string {
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      const eol = text.indexOf('\n', i);
      i = eol === -1 ? text.length : eol - 1;
      continue;
    }
    // A comment on the last item of an array/object leaves a trailing comma
    // behind. Drop it here, inside the string-aware walk — a global regex would
    // also rewrite a ",}" sitting inside a string value.
    if (ch === '}' || ch === ']') out = out.replace(/,(\s*)$/, '$1');
    out += ch;
  }
  return out;
}

function tryParse(text: string): Record<string, unknown[]> | null {
  try {
    return JSON.parse(text) as Record<string, unknown[]>;
  } catch { /* continue */ }
  // Retry after stripping comments
  try {
    return JSON.parse(stripJsonComments(text)) as Record<string, unknown[]>;
  } catch { /* continue */ }
  return null;
}

/** Attempt to repair truncated JSON by closing unclosed brackets/braces. */
export function repairTruncatedJson(text: string): string {
  let repaired = text;
  // Progressively strip trailing garbage until stable
  let prev;
  do {
    prev = repaired;
    // 1. Partial string (no closing quote): , "parti
    repaired = repaired.replace(/,?\s*"[^"]*$/, '');
    // 2. Complete dangling string (orphaned key/value) with optional colon: , "geo" or "key":
    repaired = repaired.replace(/,?\s*"[^"]*"\s*:?\s*$/, '');
    // 3. Orphan colon left after value was stripped
    repaired = repaired.replace(/\s*:\s*$/, '');
    // 4. Trailing comma
    repaired = repaired.replace(/,\s*$/, '');
  } while (repaired !== prev);

  // Track nesting stack to close in correct order (innermost first)
  const stack: string[] = [];
  let inString = false;
  let escape = false;
  for (const ch of repaired) {
    if (escape) { escape = false; continue; }
    if (ch === '\\') { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') stack.pop();
  }
  // Close unclosed structures in reverse nesting order
  while (stack.length > 0) repaired += stack.pop();
  return repaired;
}

function parseExtractionResponse(response: string): Record<string, unknown[]> {
  // Try direct JSON parse
  const direct = tryParse(response);
  if (direct) return direct;

  // Try extracting from code block
  const codeBlockMatch = response.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlockMatch?.[1]) {
    const fromBlock = tryParse(codeBlockMatch[1]);
    if (fromBlock) return fromBlock;
  }

  // Try extracting the first top-level JSON object
  const first = response.indexOf('{');
  const last = response.lastIndexOf('}');
  if (first !== -1 && last > first) {
    const fromSlice = tryParse(response.slice(first, last + 1));
    if (fromSlice) return fromSlice;
  }

  // Try repairing truncated JSON (response cut off by token limit)
  if (first !== -1) {
    const repaired = repairTruncatedJson(stripJsonComments(response.slice(first)));
    const fromRepair = tryParse(repaired);
    if (fromRepair) {
      console.warn('[neurone] Extraction response was truncated — partial results recovered');
      return fromRepair;
    }
  }

  console.warn('[neurone] Failed to parse extraction response. Length:', response.length, 'Tail:', response.slice(-200));
  return { entities: [], relationships: [], events: [] };
}

// ─── Duplicate detection ────────────────────────────────────

/** Strip diacritics and normalize to lowercase for comparison. */
function normalizeLabel(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Split a label into comparable word tokens (diacritics stripped, lowercased). */
function tokenize(s: string): Set<string> {
  return new Set(normalizeLabel(s).split(/[\s\-_.,']+/).filter((w) => w.length > 1));
}

/** Token-set similarity (Jaccard on words, order-independent). */
function jaccard(tokensA: Set<string>, tokensB: Set<string>): number {
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export function detectDuplicates(
  entities: ExtractedEntity[],
): ExtractedEntity[] {
  const existingElements: any[] = getHostAPI().stores.useDossierStore.getState().elements
    .filter((e: any) => !e.isGroup && !e.isAnnotation);

  // Normalize and tokenize each graph label once instead of once per extracted
  // entity — this loop used to run Levenshtein over freshly normalized strings
  // for every (entity, element) pair, then scan the list twice more.
  const candidates = existingElements.map((el) => ({
    id: el.id as string,
    label: el.label as string,
    norm: normalizeLabel(el.label),
    tokens: tokenize(el.label),
  }));
  const byExactLabel = new Map<string, typeof candidates[number]>();
  const byNorm = new Map<string, typeof candidates[number]>();
  for (const c of candidates) {
    if (!byExactLabel.has(c.label)) byExactLabel.set(c.label, c);
    if (!byNorm.has(c.norm)) byNorm.set(c.norm, c);
  }

  return entities.map((entity) => {
    const normName = normalizeLabel(entity.name);

    // 1. Exact match (normalized) wins outright
    let bestMatch: { id: string; label: string; similarity: number } | null = null;
    const exact = byNorm.get(normName);
    if (exact) {
      bestMatch = { id: exact.id, label: exact.label, similarity: 1.0 };
    } else if (entity.suggestedMatch) {
      // 2. LLM-suggested match, if it resolves to an existing element
      const suggested = byExactLabel.get(entity.suggestedMatch);
      if (suggested) bestMatch = { id: suggested.id, label: suggested.label, similarity: 0.95 };
    }

    // 3. Algorithmic matching: combined similarity (Levenshtein + token-set)
    if (!bestMatch) {
      const nameTokens = tokenize(entity.name);
      for (const c of candidates) {
        const sim = Math.max(
          levenshteinSimilarity(normName, c.norm),
          jaccard(nameTokens, c.tokens),
        );
        if (sim >= 0.5 && (!bestMatch || sim > bestMatch.similarity)) {
          bestMatch = { id: c.id, label: c.label, similarity: sim };
        }
      }
    }

    if (bestMatch) {
      return {
        ...entity,
        matchedElementId: bestMatch.id,
        matchSimilarity: Math.round(bestMatch.similarity * 100) / 100,
      };
    }
    return entity;
  });
}

// ─── Levenshtein (shared utility) ────────────────────────────

// Re-export for local usage — implementation in utils/levenshtein.ts
import { levenshteinSimilarity } from '../utils/levenshtein.ts';

// ─── Confidence rounding ────────────────────────────────────

/** Normalize confidence: handle 0-1 decimals (e.g. 0.9 → 90) and round to nearest 10. */
function normalizeConfidence(raw: number): number {
  // Small LLMs often return 0.0-1.0 instead of 0-100
  const v = (raw > 0 && raw <= 1) ? raw * 100 : raw;
  return Math.round(Math.max(0, Math.min(100, v)));
}

/** Round to nearest valid Confidence value (0, 10, 20, ..., 100). */
function toConfidence(raw: number): Confidence {
  const clamped = normalizeConfidence(raw);
  return (Math.round(clamped / 10) * 10) as Confidence;
}

// ─── Parse date string ──────────────────────────────────────

function parseDate(dateStr: string | undefined): Date | null {
  if (!dateStr) return null;
  // A date without time ("2026-03-03"): JavaScript reads it as UTC midnight,
  // shown 01:00 or 02:00 in France. Local midnight instead, which ZN reads
  // as the whole day, as MarkNeurone does.
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (day) {
    const d = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(dateStr);
  return isNaN(d.getTime()) ? null : d;
}

// ─── Accept entity → create element ─────────────────────────

export interface AcceptEntitySourceOptions {
  /** Element IDs to link to via a graph relation ("extrait de"). */
  sourceElementIds?: string[];
  /** Provenance parts (see utils/sourceAnchors.ts) to record in the native `source` field, instead of the generic value. */
  sourceParts?: string[];
  /** With MarkNeurone: the passage replaces the document in the source. */
  passages?: PassageContext;
}

/**
 * Provenance parts for an extracted item: the documents of the source whose
 * text mentions every given name. When none matches (name rewritten by the
 * LLM), every document of the source — the item came from one of them.
 */
export function sourcePartsFor(source: ExtractionSource | null, names: string[]): string[] {
  // ZN 2.62+ renders `[label](asset:<hash>)` as a link opening the document
  const links = getHostAPI().features?.sourceLinks === true;
  return sourceTextsFor(source, names).map((t) => sourcePart(t.reference || t.elementLabel, t.sourceKey, links));
}

/**
 * Documents of the source whose text mentions every name; all of them when
 * none does. DataLake rows (one text each): those mentioning one of the
 * names at least, never all the rows.
 */
export function sourceTextsFor(source: ExtractionSource | null, names: string[]): ExtractionSource['texts'] {
  const texts = source?.texts ?? [];
  const wanted = names.map((n) => normalizeLabel(n).replace(/\s+/g, ' ').trim()).filter(Boolean);
  const contentOf = (t: ExtractionSource['texts'][number]) => normalizeLabel(t.content).replace(/\s+/g, ' ');
  const matching = texts.filter((t) => {
    const content = contentOf(t);
    return wanted.every((n) => content.includes(n));
  });
  if (matching.length > 0) return matching;
  if (source?.perRow) return texts.filter((t) => wanted.some((n) => contentOf(t).includes(n)));
  return texts;
}

/**
 * Element source with its passages in MarkNeurone's documents, once the
 * element exists. ZN writes a new element to the Y.Doc at once but to its
 * store a little later: the source just written is passed for a new one.
 */
async function anchorElement(elementId: string, name: string, passages: PassageContext | undefined, writtenSource?: string): Promise<void> {
  if (!passages) return;
  const store = getHostAPI().stores.useDossierStore.getState();
  const element = store.elements.find((e: any) => e.id === elementId);
  const current = element ? element.source : writtenSource;
  if (current === undefined) return;
  const source = await withPassages(current, passages, { kind: 'element', targetId: elementId, names: [name] }, sourceTextsFor(passages.source, [name]));
  if (source !== null) await getHostAPI().stores.useDossierStore.getState().updateElement(elementId, { source });
}

/**
 * Gives an element the dimensions showing its whole label, when ZN's own
 * sizing would cut it. Reads the element back: its shape comes from the
 * TagSet of its first tag, applied by ZN at creation.
 */
async function fitElementToLabel(elementId: string): Promise<void> {
  const store = getHostAPI().stores.useDossierStore.getState();
  const element = store.elements.find((e: any) => e.id === elementId);
  if (!element || (element.assetIds?.length ?? 0) > 0) return; // thumbnails have their own layout
  const dims = fitLabelDimensions(element.label ?? '', element.visual ?? {});
  if (dims) await store.updateElement(elementId, { visual: dims });
}

/** Links an element to its source elements ("extrait de"), skipping links that already exist. */
async function linkToSources(elementId: string, sourceElementIds: string[] | undefined): Promise<void> {
  if (!sourceElementIds || sourceElementIds.length === 0) return;
  const store = getHostAPI().stores.useDossierStore.getState();
  const links: any[] = store.links ?? [];
  for (const sourceId of sourceElementIds) {
    if (sourceId === elementId) continue;
    const exists = links.some((l: any) => l.fromId === sourceId && l.toId === elementId && l.label === 'extrait de');
    if (exists) continue;
    await store.createLink(sourceId, elementId, {
      label: 'extrait de',
      tags: ['source:neurone'],
      direction: 'forward' as LinkDirection,
      source: GENERIC_SOURCE,
    });
  }
}

export async function acceptEntity(
  entity: ExtractedEntity,
  _dossierId: string,
  position: { x: number; y: number },
  sourceOptions?: AcceptEntitySourceOptions,
): Promise<string> {
  const { createElement } = getHostAPI().stores.useDossierStore.getState();

  const options: Record<string, unknown> = {
    // Type tag first: ZN applies the first tag's TagSet visual (icon, shape, color)
    tags: [resolveTypeTag(entity.type), 'source:neurone'],
    confidence: toConfidence(entity.confidence),
    source: appendSources('', sourceOptions?.sourceParts ?? []),
    notes: entity.context ? `Contexte d'extraction: ${entity.context}` : '',
  };
  if (entity.properties && entity.properties.length > 0) {
    options.properties = entity.properties.map((p) => ({
      key: p.key,
      value: p.value,
      ...(p.type ? { type: p.type as PropertyType } : {}),
    }));
  }
  if (entity.date) {
    const d = parseDate(entity.date);
    if (d) options.date = d;
  }
  if (entity.geo) options.geo = entity.geo;

  const element = await createElement(entity.name, position, options);
  await fitElementToLabel(element.id);
  await anchorElement(element.id, entity.name, sourceOptions?.passages, options.source as string);

  // Link extracted entity back to source elements
  await linkToSources(element.id, sourceOptions?.sourceElementIds);

  return element.id;
}

// ─── Merge entity into existing element ─────────────────────

export interface MergeSelection {
  label?: boolean;          // use extracted label
  properties?: string[];    // keys of properties to add/overwrite
  keepBoth?: string[];      // keys whose extracted value is added next to the existing one(s)
  tags?: string[];          // tags to add
  notes?: boolean;          // append extraction context to notes
  date?: boolean;           // use extracted date
  geo?: boolean;            // use extracted geo
}

/**
 * Merge selected fields from an extracted entity into an existing graph element.
 * Only modifies fields selected by the analyst — no silent overwrites.
 * Provenance is always kept: the document's anchor is appended to `source`
 * and the "extrait de" links are added, as for a new element.
 */
export async function mergeIntoElement(
  entity: ExtractedEntity,
  targetElementId: string,
  selection: MergeSelection,
  sourceOptions?: AcceptEntitySourceOptions,
): Promise<void> {
  const store = getHostAPI().stores.useDossierStore.getState();
  const existing = store.elements.find((e: any) => e.id === targetElementId);
  if (!existing) return;

  const updates: Record<string, unknown> = {};

  // Label
  if (selection.label) {
    updates.label = entity.name;
  }

  // Tags — merge, don't replace
  if (selection.tags && selection.tags.length > 0) {
    const existingTags = new Set((existing.tags ?? []) as string[]);
    const merged = [...existingTags];
    for (const tag of selection.tags) {
      if (!existingTags.has(tag)) merged.push(tag);
    }
    updates.tags = merged;
  }

  // Properties — add new, optionally overwrite existing
  if (selection.properties && selection.properties.length > 0 && entity.properties) {
    const existingProps: any[] = existing.properties ?? [];
    const existingKeys = new Set(existingProps.map((p: any) => p.key));
    const newProps = [...existingProps];
    for (const key of selection.properties) {
      const extracted = entity.properties.find((p) => p.key === key);
      if (!extracted) continue;
      const prop = {
        key: extracted.key,
        value: extracted.value,
        ...(extracted.type ? { type: extracted.type } : {}),
      };
      if (existingKeys.has(key)) {
        // Overwrite existing property
        const idx = newProps.findIndex((p: any) => p.key === key);
        if (idx >= 0) newProps[idx] = prop;
      } else {
        newProps.push(prop);
      }
    }
    updates.properties = newProps;
  }

  // Properties kept side by side — a second property with the same key, as ZN's own merge does
  if (selection.keepBoth && selection.keepBoth.length > 0 && entity.properties) {
    const props: any[] = [...((updates.properties as any[] | undefined) ?? existing.properties ?? [])];
    for (const key of selection.keepBoth) {
      const extracted = entity.properties.find((p) => p.key === key);
      if (!extracted) continue;
      if (props.some((p: any) => p.key === key && String(p.value ?? '') === String(extracted.value ?? ''))) continue;
      props.push({
        key: extracted.key,
        value: extracted.value,
        ...(extracted.type ? { type: extracted.type } : {}),
      });
    }
    updates.properties = props;
  }

  // Notes — append, don't replace
  if (selection.notes && entity.context) {
    const existingNotes = (existing.notes ?? '') as string;
    const separator = existingNotes ? '\n\n---\n' : '';
    updates.notes = existingNotes + separator + `Source neurone: ${entity.context}`;
  }

  // Date
  if (selection.date && entity.date) {
    const d = parseDate(entity.date);
    if (d) updates.date = d;
  }

  // Geo
  if (selection.geo && entity.geo) {
    updates.geo = entity.geo;
  }

  // Source — append this document, keep the others
  const parts = sourceOptions?.sourceParts ?? [];
  if (parts.length > 0) {
    const source = appendSources(existing.source, parts);
    if (source !== existing.source) updates.source = source;
  }

  if (Object.keys(updates).length > 0) {
    await store.updateElement(targetElementId, updates);
  }
  if (updates.label !== undefined) await fitElementToLabel(targetElementId);
  await anchorElement(targetElementId, entity.name, sourceOptions?.passages);

  await linkToSources(targetElementId, sourceOptions?.sourceElementIds);
}

// ─── Accept events → add to element ─────────────────────────

/** Same day and same label (normalized): the same event reported by another document. */
function isSameEvent(existing: any, label: string, date: Date): boolean {
  if (normalizeLabel(existing.label ?? '') !== normalizeLabel(label)) return false;
  const d = existing.date ? new Date(existing.date) : null;
  return !!d && d.toDateString() === date.toDateString();
}

/**
 * Adds extracted events to their elements, after the events already there.
 * An event already present (same day, same label) is not duplicated: the
 * document's anchor is appended to its `source`.
 * `sourcePartsFor` gives the provenance parts of each event.
 */
export async function acceptEvents(
  events: ExtractedEvent[],
  entityNameToElementId: Map<string, string>,
  sourcePartsFor?: (ev: ExtractedEvent) => string[],
  passages?: PassageContext,
): Promise<void> {
  const { updateElement } = getHostAPI().stores.useDossierStore.getState();

  // Group events by entity
  const eventsByEntity = new Map<string, ExtractedEvent[]>();
  for (const ev of events) {
    const elementId = entityNameToElementId.get(ev.entity);
    if (!elementId) continue;
    const existing = eventsByEntity.get(elementId) ?? [];
    existing.push(ev);
    eventsByEntity.set(elementId, existing);
  }

  for (const [elementId, entityEvents] of eventsByEntity) {
    // Read at write time: earlier iterations may have updated the store
    const element = getHostAPI().stores.useDossierStore.getState().elements.find((e: any) => e.id === elementId);
    const merged: any[] = [...(element?.events ?? [])];

    // Events to anchor on their passage, once all are in place.
    const anchored: { ev: ExtractedEvent; index: number }[] = [];
    for (const ev of entityEvents) {
      const start = parseDate(ev.date) ?? new Date();
      const parts = sourcePartsFor?.(ev) ?? [];
      const sameIdx = merged.findIndex((e) => isSameEvent(e, ev.label, start));
      if (sameIdx >= 0) {
        merged[sameIdx] = { ...merged[sameIdx], source: appendSources(merged[sameIdx].source, parts) };
        if (parts.length) anchored.push({ ev, index: sameIdx });
        continue;
      }
      const end = ev.dateEnd ? parseDate(ev.dateEnd) : null;
      // ongoing: no dateEnd (event still in progress)
      // has dateEnd: use it
      // punctual (no dateEnd, not ongoing): dateEnd = date
      const dateEnd = ev.ongoing ? undefined : (end ?? start);
      merged.push({
        id: getHostAPI().generateUUID(),
        date: start,
        ...(dateEnd && { dateEnd }),
        label: ev.label,
        ...(ev.description && { description: ev.description }),
        ...(ev.geo && { geo: ev.geo }),
        source: appendSources('', parts),
      });
      if (parts.length) anchored.push({ ev, index: merged.length - 1 });
    }

    // Event ids are known before writing: the passages go in the same write.
    for (const { ev, index } of anchored) {
      const eventId = merged[index].id;
      const source = await withPassages(
        merged[index].source,
        passages,
        { kind: 'event', targetId: elementId, names: [ev.entity], date: ev.date, eventIds: { [elementId]: eventId } },
        sourceTextsFor(passages?.source ?? null, [ev.entity]),
      );
      if (source !== null) merged[index] = { ...merged[index], source };
    }

    await updateElement(elementId, {
      events: merged,
    });
  }
}

// ─── PDF text re-extraction from OPFS ───────────────────────

export async function reExtractAssetText(
  assetId: string,
): Promise<{ text: string | null; isScanned: boolean }> {
  const api = getHostAPI();
  const asset = api.stores.useDossierStore.getState().assets.find((a: any) => a.id === assetId);
  if (!asset) return { text: null, isScanned: false };

  // Only PDFs have a recoverable text layer; for other types, no fallback path here
  const isPdf = (asset.mimeType ?? '').includes('pdf') || asset.filename?.toLowerCase().endsWith('.pdf');
  if (!isPdf) return { text: null, isScanned: false };

  const file = await api.fileService.getAssetFile(asset);
  const arrayBuffer = await file.arrayBuffer();

  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const textParts: string[] = [];
  const maxPages = Math.min(pdf.numPages, MAX_PDF_PAGES);

  for (let i = 1; i <= maxPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ');
    if (pageText.trim()) {
      textParts.push(pageText);
    }
  }

  if (textParts.length === 0) {
    // Scanned/flattened PDF — caller should offer vision OCR fallback
    return { text: null, isScanned: true };
  }

  const extractedText = textParts.join('\n\n');
  // Persist to ZN's Dexie database
  await api.db.assets.update(assetId, { extractedText });
  // Update ZN's Zustand store so aggregateTexts picks up the new text
  api.stores.useDossierStore.setState((state: any) => ({
    assets: state.assets.map((a: any) =>
      a.id === assetId ? { ...a, extractedText } : a,
    ),
  }));

  return { text: extractedText, isScanned: false };
}

// ─── Asset vision OCR (scanned PDFs attached to graph) ──────

export async function ocrAssetWithVision(
  assetId: string,
  config: SynapseConfig,
  signal?: AbortSignal,
): Promise<string | null> {
  const api = getHostAPI();
  const asset = api.stores.useDossierStore.getState().assets.find((a: any) => a.id === assetId);
  if (!asset) return null;

  const file = await api.fileService.getAssetFile(asset);
  // Wrap the OPFS Blob as a File so render helpers can consume it uniformly
  const wrapped = file instanceof File ? file : new File([file], asset.filename ?? 'asset.bin', { type: asset.mimeType ?? 'application/octet-stream' });

  const images = await renderFileToImages(wrapped);
  const text = await ocrWithVision(config, images, signal);
  if (!text.trim()) return null;

  // Persist OCR'd text just like a normal text extraction
  await api.db.assets.update(assetId, { extractedText: text });
  api.stores.useDossierStore.setState((state: any) => ({
    assets: state.assets.map((a: any) =>
      a.id === assetId ? { ...a, extractedText: text } : a,
    ),
  }));

  return text;
}

// ─── Accept relationship → create link ──────────────────────

const VALID_DIRECTIONS: LinkDirection[] = ['none', 'forward', 'backward', 'both'];

/**
 * Creates the link of an extracted relationship. When the same link already
 * exists (same label, same ends), the document's anchor is appended to its
 * `source` instead of creating a duplicate.
 */
export async function acceptRelationship(
  rel: ExtractedRelationship,
  entityNameToElementId: Map<string, string>,
  sourceParts: string[] = [],
  passages?: PassageContext,
): Promise<void> {
  const fromId = entityNameToElementId.get(rel.fromEntity);
  const toId = entityNameToElementId.get(rel.toEntity);
  if (!fromId || !toId || fromId === toId) return;

  // Check for existing link with same label between same elements (any direction)
  const store = getHostAPI().stores.useDossierStore.getState();
  const existingLinks: any[] = store.links ?? [];
  const labelNorm = normalizeLabel(rel.type);
  const duplicate = existingLinks.find((link: any) => {
    if (normalizeLabel(link.label ?? '') !== labelNorm) return false;
    const a = link.fromId ?? link.sourceId;
    const b = link.toId ?? link.targetId;
    return (a === fromId && b === toId) || (a === toId && b === fromId);
  });
  if (duplicate) {
    if (sourceParts.length > 0) {
      const source = appendSources(duplicate.source, sourceParts);
      if (source !== duplicate.source) await store.updateLink(duplicate.id, { source });
      await anchorLink(duplicate.id, rel, [fromId, toId], passages, source);
    }
    return;
  }

  const direction: LinkDirection = rel.direction && VALID_DIRECTIONS.includes(rel.direction as LinkDirection)
    ? (rel.direction as LinkDirection)
    : 'forward';

  const options: Record<string, unknown> = {
    label: rel.type,
    tags: ['source:neurone'],
    confidence: toConfidence(rel.confidence),
    source: appendSources('', sourceParts),
    direction,
    ...(rel.date && { date: parseDate(rel.date) }),
  };
  if (rel.properties && rel.properties.length > 0) {
    options.properties = rel.properties.map((p) => ({
      key: p.key,
      value: p.value,
      ...(p.type ? { type: p.type as PropertyType } : {}),
    }));
  }

  const link = await store.createLink(fromId, toId, options);
  if (sourceParts.length > 0 && link?.id) await anchorLink(link.id, rel, [fromId, toId], passages, options.source as string);
}

/** Link source with its passage (the sentence naming both ends) in MarkNeurone's documents. */
async function anchorLink(linkId: string, rel: ExtractedRelationship, ends: [string, string], passages: PassageContext | undefined, writtenSource: string): Promise<void> {
  if (!passages) return;
  const names = [rel.fromEntity, rel.toEntity];
  // As for elements: the store may not have the new link yet.
  const link = (getHostAPI().stores.useDossierStore.getState().links ?? []).find((l: any) => l.id === linkId);
  const source = await withPassages(link?.source ?? writtenSource, passages, { kind: 'link', targetId: linkId, names, linkEnds: ends }, sourceTextsFor(passages.source, names));
  if (source !== null) await getHostAPI().stores.useDossierStore.getState().updateLink(linkId, { source });
}
