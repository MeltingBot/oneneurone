// ─── Coherence Service ──────────────────────────────────────
//
// Detects inconsistencies in an investigation graph:
//   1. Temporal checks (pure logic, no LLM)
//   2. Graph anomalies (degree stats, star patterns, orphans)
//   3. Same entity under several elements (LLM; similar names are left to ZN's analysis panel)
//   4. Factual contradictions (LLM)
//   5. Narrative synthesis (LLM)
//
// Two orchestrators:
//   - runQuickCoherence(): steps 1-2 without LLM
//   - runFullCoherence(): all steps including LLM

import { getHostAPI } from '../hostAPI.ts';
import { normalizeProps, propertiesConflict } from '../utils/propertyConflict.ts';
import { formatLocalDate, todayLocal } from '../utils/dateFormat.ts';
import { sendMessageNonStreaming, withTaskBudget, ensureModelWindow, getInputCharBudget } from './synapseService.ts';
import { isRemoteEndpoint } from './endpointLocality.ts';
import { buildGraphContext, getScopedElementIds } from './contextBuilderService.ts';
import {
  buildSanitizeMap,
  sanitizeText,
  desanitizeText,
  withPseudonymNote,
} from './sanitizationService.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { getPrompt, getServiceT } from './promptsLibrary.ts';
import { wrapGraphData, neutralizeInjection } from './promptGuardService.ts';
import { isAbortError, isContextOverflow, errorMessage } from './providerError.ts';
import type {
  Anomaly,
  AnomalyCategory,
  AnomalySeverity,
  CoherenceReport,
  CoherencePhase,
  AdvancedAnalysisOptions,
  LLMStepFailure,
  SynapseConfig,
  LLMMessage,
  SanitizeMap,
} from '../types/neurone.ts';

// ─── LLM response type guards ────────────────────────────────

interface LLMDuplicate {
  entity_a: string;
  entity_b: string;
  reason?: string;
  confidence?: number;
}

interface LLMContradiction {
  description?: string;
  property_a?: string;
  property_b?: string;
  severity?: string;
  confidence?: number;
  entity_ids?: string[];
  link_label?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The duplicates of a batch answer. Some models list pairs they then reject
 * in "reason", and give their final word in another list: a final list wins,
 * and a pair marked is_duplicate: false is dropped (no wording is read, so
 * this holds in every language).
 */
function duplicateList(parsed: any): unknown[] {
  if (!isRecord(parsed)) return [];
  const finalKey = Object.keys(parsed).find((k) => /^final|^confirmed/i.test(k) && Array.isArray(parsed[k]));
  const list = (finalKey ? parsed[finalKey] : Array.isArray(parsed.duplicates) ? parsed.duplicates : []) as unknown[];
  return list.filter((d) => !(isRecord(d) && (d.is_duplicate === false || d.is_duplicate === 'false')));
}

function isValidDuplicate(v: unknown): v is LLMDuplicate {
  return isRecord(v) && typeof v.entity_a === 'string' && typeof v.entity_b === 'string';
}

function isValidContradiction(v: unknown): v is LLMContradiction {
  if (!isRecord(v)) return false;
  // Must have at least a description or property pair
  return typeof v.description === 'string'
    || (typeof v.property_a === 'string' && typeof v.property_b === 'string');
}

// ─── Helpers ────────────────────────────────────────────────

function uuid(): string {
  return getHostAPI().generateUUID();
}

function makeAnomaly(
  category: AnomalyCategory,
  severity: AnomalySeverity,
  title: string,
  description: string,
  opts: {
    elementIds?: string[];
    linkIds?: string[];
    confidence?: number;
    requiresLLM?: boolean;
  } = {},
): Anomaly {
  return {
    id: uuid(),
    category,
    severity,
    title,
    description,
    elementIds: opts.elementIds ?? [],
    linkIds: opts.linkIds ?? [],
    confidence: opts.confidence ?? 1,
    requiresLLM: opts.requiresLLM ?? false,
    detectedAt: new Date(),
  };
}

function parseDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

// Elements and links the ZN views narrow to (open tab, filters, query) —
// the same scope as the context sent to the LLM

const NO_TYPES: ReadonlySet<string> = new Set();

/** Element type: its first tag ('' without tag) */
export function elementTypeKey(el: { tags?: string[] }): string {
  return el.tags?.[0] ?? '';
}

function getElements(dossierId: string, excludedTypes: ReadonlySet<string> = NO_TYPES): any[] {
  const scope = getScopedElementIds(dossierId);
  return getHostAPI().stores.useDossierStore.getState().elements
    .filter((e: any) => (e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId) && !e.isGroup && !e.isAnnotation
      && (!scope || scope.has(e.id))
      && !excludedTypes.has(elementTypeKey(e)));
}

function getLinks(dossierId: string, excludedTypes: ReadonlySet<string> = NO_TYPES): any[] {
  const kept = new Set<string>(getElements(dossierId, excludedTypes).map((e: any) => e.id));
  return getHostAPI().stores.useDossierStore.getState().links
    .filter((l: any) => (l.dossierId === dossierId || l.dossierId === '' || l.investigationId === dossierId)
      && kept.has(l.fromId) && kept.has(l.toId));
}

function elementLabel(elements: any[], id: string): string {
  const el = elements.find((e: any) => e.id === id);
  return el?.label ?? id;
}

// Normalize ZN property format (array of {key, value}) to flat object

// Birth date property, in the languages ZN ships
const BIRTH_KEY = /naissance|birth|geburt|nacimiento|naixement|nascita|nascimento|urodzenia|geboorte|народження|jaiotz/i;

/** Full years between `birth` and today (local time). */
function ageToday(birth: Date): number {
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  if (now.getMonth() < birth.getMonth()
    || (now.getMonth() === birth.getMonth() && now.getDate() < birth.getDate())) age--;
  return age;
}

function formatProperties(props: any, max = 10): string {
  const flat = normalizeProps(props);
  // Small models get age arithmetic wrong: hand them the computed age
  let birthKey: string | null = null;
  let age: number | null = null;
  if (Array.isArray(props)) {
    const p = props.find((x: any) => BIRTH_KEY.test(x?.key ?? '') && x.value != null && x.value !== '');
    const d = p ? new Date(p.value) : null;
    if (p && d && !isNaN(d.getTime())) {
      birthKey = p.key;
      age = ageToday(d);
    }
  }
  return Object.entries(flat).slice(0, max).map(([k, v]) =>
    k === birthKey ? `  ${k}: ${v} (${age} ans au ${todayLocal()})` : `  ${k}: ${v}`,
  ).join('\n');
}

// ZN elements carry no `type`: their kind is in their tags
function elementType(el: any): string {
  const tags = Array.isArray(el.tags)
    ? el.tags.filter((t: unknown) => typeof t === 'string' && t !== '')
    : [];
  return tags.length > 0 ? tags.join(', ') : '?';
}

/**
 * Short references (E1, E2…) for the elements of an LLM batch: models
 * garble full UUIDs and answer with ids that resolve to nothing.
 * `resolve` accepts "E3", "[E3] Label", an exact id or an exact label.
 */
function buildRefs(items: any[]) {
  const refOf = new Map<string, string>();
  const byRef = new Map<string, any>();
  items.forEach((el, i) => {
    refOf.set(el.id, `E${i + 1}`);
    byRef.set(`E${i + 1}`, el);
  });
  const resolve = (raw: unknown): any | undefined => {
    if (typeof raw !== 'string') return undefined;
    const s = raw.trim();
    const ref = /^\[?(E\d+)\]?(?=\s|$)/i.exec(s);
    if (ref) {
      const el = byRef.get(ref[1]!.toUpperCase());
      if (el) return el;
    }
    const exact = items.find((e) => e.id === s || e.label === s);
    if (exact) return exact;
    const bracketed = /^\[[^\]]*\]\s*(.+)$/.exec(s);
    return bracketed ? items.find((e) => e.label === bracketed[1]!.trim()) : undefined;
  };
  // Replace references left in free text ("E3 et E5 ...") by labels
  const expand = (text: string): string =>
    text.replace(/\[?\b(E\d+)\b\]?/g, (m, r: string) => byRef.get(r)?.label ?? m);
  return { refOf, resolve, expand };
}

// ─── 1. Temporal checks (pure logic) ───────────────────────

export function checkTemporalCoherence(dossierId: string, excludedTypes: ReadonlySet<string> = NO_TYPES): Anomaly[] {
  const t = getServiceT();
  const elements = getElements(dossierId, excludedTypes);
  const links = getLinks(dossierId, excludedTypes);
  const anomalies: Anomaly[] = [];
  const now = new Date();

  // Build element existence map: id → { start: Date | null, end: Date | null }
  const existence = new Map<string, { start: Date | null; end: Date | null }>();
  for (const el of elements) {
    const start = parseDate(el.dateRange?.start) ?? parseDate(el.date);
    const end = parseDate(el.dateRange?.end);
    existence.set(el.id, { start, end });
  }

  for (const el of elements) {
    // Future date
    const elDate = parseDate(el.date);
    if (elDate && elDate > now) {
      anomalies.push(makeAnomaly('temporal', 'high',
        t('coh_future_date_title', { label: el.label }),
        t('coh_future_date_msg', { label: el.label, date: el.date }),
        { elementIds: [el.id] },
      ));
    }

    // Inverted dateRange
    const rangeStart = parseDate(el.dateRange?.start);
    const rangeEnd = parseDate(el.dateRange?.end);
    if (rangeStart && rangeEnd && rangeEnd < rangeStart) {
      anomalies.push(makeAnomaly('temporal', 'high',
        t('coh_inverted_range_title', { label: el.label }),
        t('coh_inverted_range_msg', { label: el.label }),
        { elementIds: [el.id] },
      ));
    }

    // Events outside entity existence
    const eStart = existence.get(el.id)?.start;
    const eEnd = existence.get(el.id)?.end;
    for (const evt of (el.events ?? [])) {
      const evtDate = parseDate(evt.date);
      if (!evtDate) continue;

      if (eStart && evtDate < eStart) {
        anomalies.push(makeAnomaly('temporal', 'medium',
          t('coh_event_before_title', { label: el.label }),
          t('coh_event_before_msg', { evt: evt.label, date: evt.date, label: el.label }),
          { elementIds: [el.id] },
        ));
      }
      if (eEnd && evtDate > eEnd) {
        anomalies.push(makeAnomaly('temporal', 'medium',
          t('coh_event_after_title', { label: el.label }),
          t('coh_event_after_msg', { evt: evt.label, date: evt.date, label: el.label }),
          { elementIds: [el.id] },
        ));
      }
    }
  }

  // Links dated outside entity existence
  for (const link of links) {
    const linkDate = parseDate(link.date) ?? parseDate(link.dateRange?.start);
    if (!linkDate) continue;

    for (const endpointId of [link.fromId, link.toId]) {
      const ex = existence.get(endpointId);
      if (!ex) continue;
      const dateStr = formatLocalDate(linkDate);
      if (ex.start && linkDate < ex.start) {
        anomalies.push(makeAnomaly('temporal', 'medium',
          t('coh_link_before_title'),
          t('coh_link_before_msg', { link: link.label, date: dateStr, label: elementLabel(elements, endpointId) }),
          { elementIds: [endpointId], linkIds: [link.id] },
        ));
      }
      if (ex.end && linkDate > ex.end) {
        anomalies.push(makeAnomaly('temporal', 'medium',
          t('coh_link_after_title'),
          t('coh_link_after_msg', { link: link.label, date: dateStr, label: elementLabel(elements, endpointId) }),
          { elementIds: [endpointId], linkIds: [link.id] },
        ));
      }
    }
  }

  return anomalies;
}

// ─── 2. Graph anomalies ─────────────────────────────────────

export function checkGraphAnomalies(dossierId: string, excludedTypes: ReadonlySet<string> = NO_TYPES): Anomaly[] {
  const t = getServiceT();
  const elements = getElements(dossierId, excludedTypes);
  const links = getLinks(dossierId, excludedTypes);
  const anomalies: Anomaly[] = [];

  if (elements.length === 0) return anomalies;

  // Compute degree per element
  const degree = new Map<string, number>();
  for (const el of elements) degree.set(el.id, 0);
  for (const link of links) {
    degree.set(link.fromId, (degree.get(link.fromId) ?? 0) + 1);
    degree.set(link.toId, (degree.get(link.toId) ?? 0) + 1);
  }

  const degrees = [...degree.values()];
  const mean = degrees.reduce((a, b) => a + b, 0) / degrees.length;
  const stddev = Math.sqrt(degrees.reduce((sum, d) => sum + (d - mean) ** 2, 0) / degrees.length);
  const hubThreshold = mean + 2 * stddev;

  // Hub detection (degree > mean + 2σ)
  for (const [elId, deg] of degree) {
    if (deg > hubThreshold && deg >= 15) {
      const label = elementLabel(elements, elId);
      anomalies.push(makeAnomaly('graph', 'low',
        t('coh_hub_title', { label }),
        t('coh_hub_msg', { label, deg, mean: mean.toFixed(1), threshold: hubThreshold.toFixed(1) }),
        { elementIds: [elId], confidence: 0.8 },
      ));
    }
  }

  // Isolated elements (degree = 0)
  for (const [elId, deg] of degree) {
    if (deg === 0) {
      const label = elementLabel(elements, elId);
      anomalies.push(makeAnomaly('graph', 'low',
        t('coh_isolated_title', { label }),
        t('coh_isolated_msg', { label }),
        { elementIds: [elId], confidence: 1 },
      ));
    }
  }

  // Orphan links (endpoint not in element set)
  const elementIds = new Set(elements.map((e: any) => e.id));
  for (const link of links) {
    const missing: string[] = [];
    if (!elementIds.has(link.fromId)) missing.push(link.fromId);
    if (!elementIds.has(link.toId)) missing.push(link.toId);
    if (missing.length > 0) {
      anomalies.push(makeAnomaly('graph', 'high',
        t('coh_orphan_link_title'),
        t('coh_orphan_link_msg', { link: link.label, ids: missing.join(', ') }),
        { linkIds: [link.id], confidence: 1 },
      ));
    }
  }

  return anomalies;
}

// ─── 3. Duplicate detection ─────────────────────────────────

interface DuplicateCandidate {
  id1: string;
  id2: string;
  label1: string;
  label2: string;
  similarity: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/** Counts the batches of one LLM step and keeps the first error. */
class StepFailures {
  total = 0;
  private failed = 0;
  private message = '';
  private readonly step: LLMStepFailure['step'];
  constructor(step: LLMStepFailure['step']) { this.step = step; }

  add(err: unknown): void {
    this.failed++;
    if (!this.message) this.message = errorMessage(err);
  }

  result(): LLMStepFailure | null {
    return this.failed > 0
      ? { step: this.step, failed: this.failed, total: this.total, message: this.message }
      : null;
  }
}

/**
 * Runs a batch; when the server finds it too long for the model window
 * (size estimates are approximate), runs its two halves instead — twice at most.
 */
async function runWithSplit<T>(
  batch: T,
  run: (b: T) => Promise<void>,
  split: (b: T) => [T, T] | null,
  depth = 0,
): Promise<void> {
  try {
    await run(batch);
  } catch (err) {
    const parts = depth < 2 && isContextOverflow(err) ? split(batch) : null;
    if (!parts) throw err;
    for (const part of parts) await runWithSplit(part, run, split, depth + 1);
  }
}

/** Splits an array in two halves, or null when it cannot be split. */
function halves<T>(items: T[]): [T[], T[]] | null {
  if (items.length < 2) return null;
  const mid = Math.ceil(items.length / 2);
  return [items.slice(0, mid), items.slice(mid)];
}

/** Packs items in order into groups of at most `maxChars` (an oversized item stays alone). */
function packBySize<T>(items: T[], sizeOf: (item: T) => number, maxChars: number): T[][] {
  const groups: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const item of items) {
    const n = sizeOf(item);
    if (current.length > 0 && size + n > maxChars) {
      groups.push(current);
      current = [];
      size = 0;
    }
    current.push(item);
    size += n;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

export async function confirmDuplicatesLLM(
  config: SynapseConfig,
  candidates: DuplicateCandidate[],
  dossierId: string,
  signal?: AbortSignal,
  onProgress?: (current: number, total: number, label: string) => void,
): Promise<Anomaly[]> {
  const elements = getElements(dossierId);
  const anomalies: Anomaly[] = [];
  const total = candidates.length;
  let current = 0;

  for (const cand of candidates) {
    if (signal?.aborted) break;
    current++;
    onProgress?.(current, total, `${cand.label1} / ${cand.label2}`);

    const el1 = elements.find((e: any) => e.id === cand.id1);
    const el2 = elements.find((e: any) => e.id === cand.id2);
    if (!el1 || !el2) continue;

    const prompt = getPrompt('coherence-duplicate-confirm', {
      LABEL_1: cand.label1,
      PROPERTIES_1: formatProperties(el1.properties ?? {}),
      LABEL_2: cand.label2,
      PROPERTIES_2: formatProperties(el2.properties ?? {}),
    });

    try {
      const messages: LLMMessage[] = [
        { role: 'user', content: wrapGraphData(neutralizeInjection(prompt)) },
      ];
      const response = await sendMessageNonStreaming(
        withTaskBudget(config, 'coherence'), messages, signal, true,
      );
      const parsed = tryParseJSON(response);
      if (parsed?.is_duplicate) {
        const t = getServiceT();
        anomalies.push(makeAnomaly('duplicate', 'medium',
          t('coh_dup_llm_title'),
          t('coh_dup_llm_msg', { label1: cand.label1, label2: cand.label2, reason: parsed.reason ?? t('coh_dup_llm_fallback') }),
          {
            elementIds: [cand.id1, cand.id2],
            confidence: parsed.confidence ?? 0.7,
            requiresLLM: true,
          },
        ));
      }
    } catch (err) {
      console.error('[CoherenceService] Duplicate LLM check failed:', err);
    }
  }

  return anomalies;
}

// ─── 3b. Batch duplicate detection (LLM) ────────────────────

/** One element as the duplicate step sends it */
function duplicateLine(el: any, ref: string): string {
  const props = normalizeProps(el.properties);
  const propsStr = Object.entries(props).slice(0, 8)
    .map(([k, v]) => `  ${k}: ${v}`).join('\n');
  return `- [${ref}] ${el.label} (type: ${elementType(el)})${propsStr ? '\n' + propsStr : ''}`;
}

/** Words of a label or value, accents and case folded */
function foldWords(text: string): string[] {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z0-9@]+/).filter(Boolean);
}

/** Compact form of an identifier-like value (phone, IBAN, number, e-mail), or null */
function identifierKey(value: string): string | null {
  const v = value.trim();
  // A date is shared by many people (birth, membership): never an identifier
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(v) || /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(v)) return null;
  const compact = v.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s.\-_/()]+/g, '');
  // Short values (amounts, counts, years) are not identifiers either
  if (compact.length < 7 || (!/\d/.test(compact) && !compact.includes('@'))) return null;
  return /^\+?33\d{9}$/.test(compact) ? '0' + compact.slice(-9) : compact.replace(/^\+/, '');
}

/**
 * Candidate groups of possible duplicates in a large group, chosen by the
 * code before the model judges them: elements sharing an identifier-like
 * value (phone, IBAN, e-mail, number), a rare word of their name, or the
 * start of a rare word (Dupont / Dupond). Rare: carried by a few elements
 * only, so common first names or cities do not pair everything.
 */
function duplicateCandidateGroups(items: any[]): any[][] {
  const byKey = new Map<string, any[]>();
  const add = (key: string, el: any) => {
    const list = byKey.get(key) ?? [];
    if (list[list.length - 1] !== el) list.push(el);
    byKey.set(key, list);
  };
  for (const el of items) {
    for (const p of el.properties ?? []) {
      // Dates are shared by many people (ZN stores date properties as Date
      // objects, whose text form escapes the pattern in identifierKey)
      if (p.value == null || p.value instanceof Date || p.type === 'date' || p.type === 'datetime') continue;
      const id = identifierKey(String(p.value));
      if (id) add(`id:${id}`, el);
    }
    for (const w of new Set(foldWords(el.label ?? ''))) {
      if (w.length < 3 || /^\d+$/.test(w)) continue;
      add(`w:${w}`, el);
      if (w.length >= 5) add(`p:${w.slice(0, 4)}`, el);
    }
  }
  const seen = new Set<string>();
  const groups: any[][] = [];
  for (const [key, list] of byKey) {
    const max = key.startsWith('id:') ? 10 : 5;
    if (list.length < 2 || list.length > max) continue;
    const sig = list.map((e) => e.id).sort().join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    groups.push(list);
  }
  return groups;
}

/**
 * Batches the duplicate step sends, without sending anything: shared by the
 * run and the estimate. Few elements: all together; otherwise by type. A
 * type too large for one request is narrowed to candidate groups chosen by
 * the code, kept whole in a batch, so two duplicates are never split.
 */
async function planDuplicateChunks(
  config: SynapseConfig,
  elements: any[],
): Promise<{ chunks: { label: string; items: any[] }[]; promptChars: number }> {
  const CHUNK_THRESHOLD = 80;
  const groups: { label: string; items: any[] }[] = [];
  if (elements.length <= CHUNK_THRESHOLD) {
    groups.push({ label: 'all', items: elements });
  } else {
    const byType = new Map<string, any[]>();
    for (const el of elements) {
      const type = el.tags?.[0] ?? 'unknown';
      if (!byType.has(type)) byType.set(type, []);
      byType.get(type)!.push(el);
    }
    for (const [type, items] of byType) {
      if (items.length >= 2) groups.push({ label: type, items });
    }
  }

  // Each request fits the model window
  await ensureModelWindow(config);
  const promptChars = getPrompt('coherence-duplicate-batch', { ENTITIES_BATCH: '' }).length;
  const maxChars = getInputCharBudget(config, 'coherence', promptChars + 2000);
  const sizeOf = (el: any) => duplicateLine(el, 'E0000').length + 2;
  const chunks: { label: string; items: any[] }[] = [];
  for (const group of groups) {
    const total = group.items.reduce((n, el) => n + sizeOf(el), 0);
    if (total <= maxChars) {
      chunks.push({ label: group.label, items: group.items });
      continue;
    }
    // Too large for one request: candidate groups only, packed whole
    const candidates = duplicateCandidateGroups(group.items);
    const packed = packBySize(candidates, (g) => g.reduce((n: number, el: any) => n + sizeOf(el), 0), maxChars);
    packed.forEach((part, i) => {
      const items = [...new Set(part.flat())];
      if (items.length >= 2) chunks.push({ label: packed.length > 1 ? `${group.label} ${i + 1}/${packed.length}` : group.label, items });
    });
  }
  return { chunks, promptChars };
}


/**
 * Batch duplicate detection: sends all elements (or chunks by type)
 * to the LLM in a single call using coherence-duplicate-batch prompt.
 * Replaces N*(N-1)/2 pair-by-pair calls with 1 call per chunk.
 */
export async function confirmDuplicatesBatch(
  config: SynapseConfig,
  dossierId: string,
  signal?: AbortSignal,
  onProgress?: (label: string) => void,
  sanitizeMap: SanitizeMap | null = null,
  excludedTypes: ReadonlySet<string> = NO_TYPES,
): Promise<{ anomalies: Anomaly[]; llmCalls: number; failure: LLMStepFailure | null }> {
  const clear = (v: unknown) => (sanitizeMap && typeof v === 'string' ? desanitizeText(v, sanitizeMap) : v);
  const elements = getElements(dossierId, excludedTypes);
  if (elements.length < 2) return { anomalies: [], llmCalls: 0, failure: null };
  const failures = new StepFailures('duplicates');

  const anomalies: Anomaly[] = [];
  let llmCalls = 0;
  const { chunks } = await planDuplicateChunks(config, elements);
  const analyze = async (items: any[]) => {
    const refs = buildRefs(items);
    const batch = items.map((el: any) => duplicateLine(el, refs.refOf.get(el.id)!)).join('\n\n');

    const prompt = withPseudonymNote(getPrompt('coherence-duplicate-batch', {
      ENTITIES_BATCH: sanitizeMap ? sanitizeText(batch, sanitizeMap) : batch,
    }), sanitizeMap);

    const messages: LLMMessage[] = [
      { role: 'user', content: wrapGraphData(neutralizeInjection(prompt)) },
    ];
    const response = await sendMessageNonStreaming(
      withTaskBudget(config, 'coherence'), messages, signal, true,
    );
    llmCalls++;

    const parsed = tryParseJSON(response);
    const list = duplicateList(parsed);
    if (list.length > 0) {
      const t = getServiceT();
      for (const raw of list) {
        if (!isValidDuplicate(raw)) continue;
        const dup = raw;
        // Unresolved or self-pairs point at nothing in the graph: drop them
        const elA = refs.resolve(clear(dup.entity_a));
        const elB = refs.resolve(clear(dup.entity_b));
        if (!elA || !elB || elA.id === elB.id) continue;
        // Tagged with nothing in common (a document vs the act it covers,
        // a website vs its company): different objects, whatever the model says
        const tagsA: string[] = elA.tags ?? [];
        const tagsB: string[] = elB.tags ?? [];
        if (tagsA.length > 0 && tagsB.length > 0 && !tagsA.some((tg) => tagsB.includes(tg))) continue;
        // A property with different values: two different objects
        if (propertiesConflict(elA, elB)) continue;

        anomalies.push(makeAnomaly('duplicate', 'medium',
          t('coh_dup_llm_title'),
          t('coh_dup_llm_msg', {
            label1: elA.label,
            label2: elB.label,
            reason: dup.reason ? refs.expand(clear(dup.reason) as string) : t('coh_dup_llm_fallback'),
          }),
          {
            elementIds: [elA.id, elB.id],
            confidence: dup.confidence ?? 0.7,
            requiresLLM: true,
          },
        ));
      }
    }
  };

  for (const chunk of chunks) {
    throwIfAborted(signal);
    onProgress?.(chunk.label);
    failures.total++;
    try {
      await runWithSplit(chunk.items, analyze, halves);
    } catch (err) {
      if (isAbortError(err)) throw err;
      console.error('[CoherenceService] Batch duplicate check failed:', err);
      failures.add(err);
    }
  }

  return { anomalies, llmCalls, failure: failures.result() };
}

// ─── 4. Factual contradictions (LLM) ───────────────────────

export async function checkFactualContradictions(
  config: SynapseConfig,
  dossierId: string,
  signal?: AbortSignal,
  onProgress?: (current: number, total: number, label: string) => void,
): Promise<{ anomalies: Anomaly[]; llmCalls: number }> {
  const elements = getElements(dossierId);
  const links = getLinks(dossierId);
  const anomalies: Anomaly[] = [];
  let llmCalls = 0;

  // Count eligible entities + links for progress
  const eligibleEntities = elements.filter((e: any) => {
    const p = normalizeProps(e.properties);
    return Object.keys(p).length >= 3;
  });
  const eligibleLinks = links.filter((lk: any) => {
    const elA = elements.find((e: any) => e.id === lk.fromId);
    const elB = elements.find((e: any) => e.id === lk.toId);
    if (!elA || !elB) return false;
    return Object.keys(normalizeProps(elA.properties)).length >= 2
      && Object.keys(normalizeProps(elB.properties)).length >= 2;
  });
  const total = eligibleEntities.length + eligibleLinks.length;
  let current = 0;

  // Per-entity contradictions (entities with >= 3 properties)
  for (const el of elements) {
    if (signal?.aborted) break;
    const props = normalizeProps(el.properties);
    const propCount = Object.keys(props).length;
    if (propCount < 3) continue;
    current++;
    onProgress?.(current, total, el.label);

    const prompt = getPrompt('coherence-factual-entity', {
      LABEL: el.label,
      PROPERTIES: formatProperties(props),
    });

    try {
      const messages: LLMMessage[] = [
        { role: 'user', content: wrapGraphData(neutralizeInjection(prompt)) },
      ];
      const response = await sendMessageNonStreaming(
        withTaskBudget(config, 'coherence'), messages, signal, true,
      );
      llmCalls++;
      const parsed = tryParseJSON(response);
      if (parsed?.contradictions && Array.isArray(parsed.contradictions)) {
        const t = getServiceT();
        for (const raw of parsed.contradictions) {
          if (!isValidContradiction(raw)) continue;
          const c = raw;
          anomalies.push(makeAnomaly('factual',
            (['high', 'medium', 'low'].includes(c.severity ?? '') ? c.severity as AnomalySeverity : 'medium'),
            t('coh_contradiction_title', { label: el.label }),
            c.description ?? `${c.property_a ?? '?'} vs ${c.property_b ?? '?'}`,
            {
              elementIds: [el.id],
              confidence: c.confidence ?? 0.8,
              requiresLLM: true,
            },
          ));
        }
      }
    } catch (err) {
      console.error('[CoherenceService] Entity contradiction check failed:', err);
    }
  }

  // Per-linked-pair contradictions
  for (const link of links) {
    if (signal?.aborted) break;
    const elA = elements.find((e: any) => e.id === link.fromId);
    const elB = elements.find((e: any) => e.id === link.toId);
    if (!elA || !elB) continue;

    const propsA = normalizeProps(elA.properties);
    const propsB = normalizeProps(elB.properties);
    const countA = Object.keys(propsA).length;
    const countB = Object.keys(propsB).length;
    if (countA < 2 || countB < 2) continue;
    current++;
    onProgress?.(current, total, `${elA.label} / ${elB.label}`);

    const prompt = getPrompt('coherence-factual-linked', {
      LINK_LABEL: link.label,
      LABEL_A: elA.label,
      PROPERTIES_A: formatProperties(propsA),
      LABEL_B: elB.label,
      PROPERTIES_B: formatProperties(propsB),
    });

    try {
      const messages: LLMMessage[] = [
        { role: 'user', content: wrapGraphData(neutralizeInjection(prompt)) },
      ];
      const response = await sendMessageNonStreaming(
        withTaskBudget(config, 'coherence'), messages, signal, true,
      );
      llmCalls++;
      const parsed = tryParseJSON(response);
      if (parsed?.contradictions && Array.isArray(parsed.contradictions)) {
        const t = getServiceT();
        for (const c of parsed.contradictions) {
          anomalies.push(makeAnomaly('factual',
            (c.severity as AnomalySeverity) || 'medium',
            t('coh_contradiction_pair_title', { label1: elA.label, label2: elB.label }),
            c.description ?? `${c.property_a} vs ${c.property_b}`,
            {
              elementIds: [elA.id, elB.id],
              linkIds: [link.id],
              confidence: c.confidence ?? 0.7,
              requiresLLM: true,
            },
          ));
        }
      }
    } catch (err) {
      console.error('[CoherenceService] Linked-pair contradiction check failed:', err);
    }
  }

  return { anomalies, llmCalls };
}

// ─── 4b. Batch factual contradictions (LLM) ─────────────────

/**
 * Batch factual contradiction detection: sends all entities + linked pairs
 * in a single call (or chunked if too large) instead of per-entity/per-link.
 */
type FactualItem = { kind: 'entity' | 'link' | 'linked'; text: string; type?: string };
/** An element checked with the relations it carries (el null: relations alone) */
type FactualGroup = { el: any | null; links: any[] };

/** Date of a link, written for the model ('' without date) */
function linkDateText(lk: any): string {
  const d = (v: unknown) => (v instanceof Date && !isNaN(v.getTime()) ? formatLocalDate(v) : '');
  if (lk.date) return d(lk.date);
  const start = d(lk.dateRange?.start);
  const end = d(lk.dateRange?.end);
  return start || end ? `${start || '?'} → ${end || '?'}` : '';
}

/**
 * Batches the factual step sends, without sending anything: shared by the
 * run and the estimate. Null when nothing is eligible.
 */
async function planFactualChunks(
  config: SynapseConfig,
  elements: any[],
  links: any[],
): Promise<{
  chunks: FactualGroup[][];
  refs: ReturnType<typeof buildRefs>;
  promptChars: number;
  render: (chunk: FactualGroup[]) => FactualItem[];
} | null> {
  const refs = buildRefs(elements);

  // Entities with at least one property (a vehicle may carry only its plate),
  // grouped by type so the model compares a value with its peers'; linked
  // pairs with >= 2 props each
  const elementById = new Map<string, any>(elements.map((e: any) => [e.id, e]));
  const eligibleLinks = links.filter((lk: any) => {
    const elA = elementById.get(lk.fromId);
    const elB = elementById.get(lk.toId);
    if (!elA || !elB) return false;
    return Object.keys(normalizeProps(elA.properties)).length >= 2
      && Object.keys(normalizeProps(elB.properties)).length >= 2;
  });

  // Within a type, the elements sharing their most linked neighbour follow
  // each other: the cards of the neighbours then come once for many relations
  const degree = new Map<string, number>();
  for (const lk of eligibleLinks) {
    degree.set(lk.fromId, (degree.get(lk.fromId) ?? 0) + 1);
    degree.set(lk.toId, (degree.get(lk.toId) ?? 0) + 1);
  }
  const anchor = new Map<string, string>();
  for (const lk of eligibleLinks) {
    for (const [self, other] of [[lk.fromId, lk.toId], [lk.toId, lk.fromId]] as const) {
      const cur = anchor.get(self);
      if (!cur || (degree.get(other) ?? 0) > (degree.get(cur) ?? 0)) anchor.set(self, other);
    }
  }
  const typeCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
  const eligibleEntities = elements
    .filter((e: any) => Object.keys(normalizeProps(e.properties)).length >= 1)
    .sort((a: any, b: any) => typeCollator.compare(elementTypeKey(a), elementTypeKey(b))
      || (anchor.get(a.id) ?? '').localeCompare(anchor.get(b.id) ?? '')
      || typeCollator.compare(a.label ?? '', b.label ?? ''));

  if (eligibleEntities.length === 0 && eligibleLinks.length === 0) return null;

  const ref = (el: any) => `[${refs.refOf.get(el.id)}] ${el.label}`;
  const card = (el: any) => `### ${ref(el)} (${elementType(el)})\n${formatProperties(el.properties)}`;
  // A relation is one line: the cards of its ends are in the same batch,
  // once each, however many relations share them
  const linkLine = (lk: any) => {
    const date = linkDateText(lk);
    const props = Object.entries(normalizeProps(lk.properties)).slice(0, 5)
      .map(([k, v]) => `${k}: ${v}`).join(' ; ');
    const extra = [date, props].filter(Boolean).join(' ; ');
    return `- ${refs.refOf.get(lk.fromId)} —[${lk.label || '?'}]→ ${refs.refOf.get(lk.toId)}${extra ? ` (${extra})` : ''}`;
  };

  // Every relation goes out once, next to one of its ends: its source when
  // that one is checked, otherwise its target, otherwise on its own
  const eligibleIds = new Set<string>(eligibleEntities.map((e: any) => e.id));
  const linksOf = new Map<string, any[]>();
  const looseLinks: any[] = [];
  for (const lk of eligibleLinks) {
    const owner = eligibleIds.has(lk.fromId) ? lk.fromId : eligibleIds.has(lk.toId) ? lk.toId : null;
    if (!owner) { looseLinks.push(lk); continue; }
    if (!linksOf.has(owner)) linksOf.set(owner, []);
    linksOf.get(owner)!.push(lk);
  }
  const groups: FactualGroup[] = [
    ...eligibleEntities.map((el: any) => ({ el, links: linksOf.get(el.id) ?? [] })),
    ...looseLinks.map((lk) => ({ el: null, links: [lk] })),
  ];

  // Each request fits the model window
  await ensureModelWindow(config);
  const promptChars = getPrompt('coherence-factual-batch', { GRAPH_BATCH: '' }).length;
  const maxChars = getInputCharBudget(config, 'coherence', promptChars + 2000);

  // Packed group by group: an element's card goes once per batch, whether it
  // is checked there or only stands at the other end of a relation. A batch
  // stays a list of groups, so a split (overflow) keeps cards and relations together
  const render = (chunk: FactualGroup[]): FactualItem[] => {
    const seen = new Set<string>();
    const out: FactualItem[] = [];
    for (const g of chunk) {
      if (g.el) {
        out.push({ kind: 'entity', text: card(g.el), type: elementTypeKey(g.el) || '?' });
        seen.add(g.el.id);
      }
      for (const lk of g.links) {
        for (const id of [lk.fromId, lk.toId]) {
          if (seen.has(id)) continue;
          out.push({ kind: 'linked', text: card(elementById.get(id)) });
          seen.add(id);
        }
        out.push({ kind: 'link', text: linkLine(lk) });
      }
    }
    return out;
  };
  const chunks: FactualGroup[][] = [];
  let current: FactualGroup[] = [];
  let size = 0;
  let shown = new Set<string>();
  // Size a group adds to a batch whose cards are `seen`
  const added = (g: FactualGroup, seen: Set<string>): number => {
    let n = 0;
    if (g.el) { n += card(g.el).length + 2; seen.add(g.el.id); }
    for (const lk of g.links) {
      for (const id of [lk.fromId, lk.toId]) {
        if (seen.has(id)) continue;
        n += card(elementById.get(id)).length + 2;
        seen.add(id);
      }
      n += linkLine(lk).length + 2;
    }
    return n;
  };
  for (const g of groups) {
    const trial = new Set(shown);
    let n = added(g, trial);
    if (current.length > 0 && size + n > maxChars) {
      chunks.push(current);
      current = [];
      size = 0;
      shown = new Set();
      n = added(g, shown);
    } else {
      shown = trial;
    }
    current.push(g);
    size += n;
  }
  if (current.length > 0) chunks.push(current);
  return { chunks, refs, promptChars, render };
}

/** One factual batch as text: entities grouped by type behind a marker, related elements, then relations */
function factualBatchText(chunk: FactualItem[]): string {
  let lastType: string | null = null;
  const entitiesBlock = chunk.filter((it) => it.kind === 'entity').map((it) => {
    const marker = it.type !== lastType ? `--- Type : ${it.type} ---\n\n` : '';
    lastType = it.type ?? null;
    return marker + it.text;
  }).join('\n\n');
  const linkedBlock = chunk.filter((it) => it.kind === 'linked').map((it) => it.text).join('\n\n');
  const linksBlock = chunk.filter((it) => it.kind === 'link').map((it) => it.text).join('\n');
  return [
    entitiesBlock ? `## Entites\n\n${entitiesBlock}` : '',
    linkedBlock ? `## Entites reliees (pour les relations seulement)\n\n${linkedBlock}` : '',
    linksBlock ? `## Relations\n\n${linksBlock}` : '',
  ].filter(Boolean).join('\n\n');
}

export async function checkFactualContradictionsBatch(
  config: SynapseConfig,
  dossierId: string,
  signal?: AbortSignal,
  onProgress?: (label: string) => void,
  sanitizeMap: SanitizeMap | null = null,
  excludedTypes: ReadonlySet<string> = NO_TYPES,
): Promise<{ anomalies: Anomaly[]; llmCalls: number; failure: LLMStepFailure | null }> {
  const clear = (v: unknown) => (sanitizeMap && typeof v === 'string' ? desanitizeText(v, sanitizeMap) : v);
  const elements = getElements(dossierId, excludedTypes);
  const links = getLinks(dossierId, excludedTypes);
  const anomalies: Anomaly[] = [];
  let llmCalls = 0;
  const failures = new StepFailures('factual');

  if (elements.length === 0) return { anomalies, llmCalls, failure: null };
  const plan = await planFactualChunks(config, elements, links);
  if (!plan) return { anomalies, llmCalls, failure: null };
  const { chunks, refs, render } = plan;

  const analyze = async (chunk: FactualGroup[]) => {
    const graphBatch = factualBatchText(render(chunk));

    const prompt = withPseudonymNote(getPrompt('coherence-factual-batch', {
      GRAPH_BATCH: sanitizeMap ? sanitizeText(graphBatch, sanitizeMap) : graphBatch,
    }), sanitizeMap);

    const messages: LLMMessage[] = [
      { role: 'user', content: wrapGraphData(neutralizeInjection(prompt)) },
    ];
    const response = await sendMessageNonStreaming(
      withTaskBudget(config, 'coherence'), messages, signal, true,
    );
    llmCalls++;

    const parsed = tryParseJSON(response);
    if (parsed?.contradictions && Array.isArray(parsed.contradictions)) {
      const t = getServiceT();
      for (const raw of parsed.contradictions) {
        if (!isValidContradiction(raw)) continue;
        const c = raw;
        const ids: string[] = Array.isArray(c.entity_ids) ? c.entity_ids.filter((id): id is string => typeof id === 'string') : [];
        const resolvedIds = [...new Set(
          ids.map((id: string) => refs.resolve(clear(id))?.id).filter(Boolean) as string[],
        )];

        const linkId = c.link_label
          ? links.find((lk: any) => lk.label === c.link_label
            && resolvedIds.includes(lk.fromId) && resolvedIds.includes(lk.toId))?.id
          : undefined;

        const title = resolvedIds.length > 1
          ? t('coh_contradiction_pair_title', {
              label1: elementLabel(elements, resolvedIds[0]!),
              label2: elementLabel(elements, resolvedIds[1]!),
            })
          : t('coh_contradiction_title', {
              label: resolvedIds[0] ? elementLabel(elements, resolvedIds[0]) : '?',
            });

        anomalies.push(makeAnomaly('factual',
          (['high', 'medium', 'low'].includes(c.severity ?? '') ? c.severity as AnomalySeverity : 'medium'),
          title,
          c.description
            ? refs.expand(clear(c.description) as string)
            : `${clear(c.property_a) ?? '?'} vs ${clear(c.property_b) ?? '?'}`,
          {
            elementIds: resolvedIds,
            linkIds: linkId ? [linkId] : [],
            confidence: c.confidence ?? 0.8,
            requiresLLM: true,
          },
        ));
      }
    }
  };

  for (let ci = 0; ci < chunks.length; ci++) {
    throwIfAborted(signal);
    failures.total++;
    onProgress?.(chunks.length > 1 ? `lot ${ci + 1}/${chunks.length}` : 'analyse');
    try {
      await runWithSplit(chunks[ci]!, analyze, halves);
    } catch (err) {
      if (isAbortError(err)) throw err;
      console.error('[CoherenceService] Batch factual check failed:', err);
      failures.add(err);
    }
  }

  return { anomalies, llmCalls, failure: failures.result() };
}

// ─── 5. Narrative synthesis (LLM) ──────────────────────────

export async function generateCoherenceSynthesis(
  config: SynapseConfig,
  anomalies: Anomaly[],
  signal?: AbortSignal,
  sanitizeMap: SanitizeMap | null = null,
): Promise<Anomaly | null> {
  if (anomalies.length === 0) return null;

  // Most severe first, within the model window: on a large dossier the
  // findings can outgrow it; the count left out is told to the model
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const summary = anomalies
    .filter((a) => a.category !== 'synthesis')
    .sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || (b.confidence ?? 0) - (a.confidence ?? 0))
    .map((a) => ({
      category: a.category,
      severity: a.severity,
      title: a.title,
      description: a.description,
      confidence: a.confidence,
    }));
  await ensureModelWindow(config);
  const budget = getInputCharBudget(config, 'coherence', getPrompt('coherence-synthesis', { ANOMALIES_JSON: '' }).length + 200);
  const kept: typeof summary = [];
  let used = 2;
  for (const item of summary) {
    const n = JSON.stringify(item, null, 2).length + 2;
    if (used + n > budget && kept.length > 0) break;
    kept.push(item);
    used += n;
  }
  const left = summary.length - kept.length;
  const anomaliesJson = JSON.stringify(kept, null, 2)
    + (left > 0 ? `\n\n(${left} autres incoherences de moindre gravite non detaillees, sur ${summary.length} au total)` : '');
  const prompt = withPseudonymNote(getPrompt('coherence-synthesis', {
    ANOMALIES_JSON: sanitizeMap ? sanitizeText(anomaliesJson, sanitizeMap) : anomaliesJson,
  }), sanitizeMap);

  // Provider errors propagate: runFullCoherence reports them
  const messages: LLMMessage[] = [
    { role: 'user', content: prompt },
  ];
  const response = await sendMessageNonStreaming(
    withTaskBudget(config, 'coherence'), messages, signal,
  );

  // Some models wrap the whole Markdown answer in a ``` fence
  const raw = sanitizeMap ? desanitizeText(response, sanitizeMap) : response;
  const text = raw.trim()
    .replace(/^```[a-zA-Z]*\s*\n/, '')
    .replace(/\n?```\s*$/, '')
    .trim();

  const t = getServiceT();
  return makeAnomaly('synthesis', 'low',
    t('coh_synthesis_title'),
    text,
    { requiresLLM: true, confidence: 1 },
  );
}

// ─── JSON parse helper ──────────────────────────────────────

function tryParseJSON(text: string): any {
  const trimmed = text.trim();

  // Direct parse
  try { return JSON.parse(trimmed); } catch { /* continue */ }

  // Code block extraction
  const codeBlock = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlock) {
    try { return JSON.parse(codeBlock[1]!); } catch { /* continue */ }
  }

  // First brace → last brace
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first !== -1 && last > first) {
    try { return JSON.parse(trimmed.slice(first, last + 1)); } catch { /* continue */ }
  }

  return null;
}

// ─── Orchestrators ──────────────────────────────────────────

export async function runQuickCoherence(dossierId: string): Promise<CoherenceReport> {
  const start = Date.now();
  const elements = getElements(dossierId);
  const links = getLinks(dossierId);

  const temporal = checkTemporalCoherence(dossierId);
  const graph = checkGraphAnomalies(dossierId);
  // Similar names: ZN's own analysis panel lists them
  const anomalies = [...temporal, ...graph];

  return {
    id: uuid(),
    dossierId,
    anomalies,
    analyzedAt: new Date(),
    durationMs: Date.now() - start,
    llmUsed: false,
    providerType: 'none',
    stats: {
      elementsAnalyzed: elements.length,
      linksAnalyzed: links.length,
      temporalChecks: temporal.length,
      graphChecks: graph.length,
      llmCalls: 0,
    },
  };
}

export const ALL_ADVANCED_STEPS: AdvancedAnalysisOptions = {
  steps: { duplicates: true, factual: true, synthesis: true, impulses: true },
  excludedTypes: [],
};

export async function runFullCoherence(
  config: SynapseConfig,
  dossierId: string,
  signal?: AbortSignal,
  onPhase?: (phase: CoherencePhase, detail?: string) => void,
  options: AdvancedAnalysisOptions = ALL_ADVANCED_STEPS,
): Promise<CoherenceReport> {
  const start = Date.now();
  const { steps } = options;
  const excluded: ReadonlySet<string> = new Set(options.excludedTypes);
  const elements = getElements(dossierId, excluded);
  const links = getLinks(dossierId, excluded);
  let totalLLMCalls = 0;

  // Phase 1: Temporal
  onPhase?.('temporal');
  const temporal = checkTemporalCoherence(dossierId, excluded);

  // Phase 2: Graph
  onPhase?.('graph');
  const graph = checkGraphAnomalies(dossierId, excluded);

  // Phase 3: Duplicates (algorithmic — certain only)

  // Cloud providers: pseudonymize what leaves the machine, as the other
  // LLM features do (one map for all phases, so tokens stay consistent)
  const neurone = useNeuroneStore.getState();
  const sanitizeMap = isRemoteEndpoint(config) && neurone.sanitizationEnabled
    ? buildSanitizeMap(buildGraphContext(dossierId), neurone.sanitizationMode)
    : null;

  const llmFailures: LLMStepFailure[] = [];

  // Phase 4: LLM batch duplicate detection (single call instead of N*(N-1)/2)
  let dupLLM: Anomaly[] = [];
  if (steps.duplicates) {
    onPhase?.('llm-duplicates');
    const result = await confirmDuplicatesBatch(
      config, dossierId, signal,
      (label) => onPhase?.('llm-duplicates', label),
      sanitizeMap, excluded,
    );
    dupLLM = result.anomalies;
    totalLLMCalls += result.llmCalls;
    if (result.failure) llmFailures.push(result.failure);
  }

  // Phase 5: LLM factual contradictions (batch)
  let factual: Anomaly[] = [];
  if (steps.factual) {
    onPhase?.('llm-factual');
    const result = await checkFactualContradictionsBatch(config, dossierId, signal,
      (label) => onPhase?.('llm-factual', label),
      sanitizeMap, excluded,
    );
    factual = result.anomalies;
    totalLLMCalls += result.llmCalls;
    if (result.failure) llmFailures.push(result.failure);
  }

  // Phase 6: LLM synthesis (single call — OK even for browser models)
  const allBeforeSynthesis = [...temporal, ...graph, ...dupLLM, ...factual];
  let synthesis: Anomaly | null = null;
  if (steps.synthesis && allBeforeSynthesis.length > 0) {
    onPhase?.('llm-synthesis');
    try {
      synthesis = await generateCoherenceSynthesis(config, allBeforeSynthesis, signal, sanitizeMap);
      if (synthesis) totalLLMCalls++;
    } catch (err) {
      if (isAbortError(err)) throw err;
      console.error('[CoherenceService] Synthesis failed:', err);
      llmFailures.push({ step: 'synthesis', failed: 1, total: 1, message: errorMessage(err) });
    }
  }

  onPhase?.('complete');

  const anomalies = [...allBeforeSynthesis];
  if (synthesis) anomalies.push(synthesis);

  const narrowed = options.excludedTypes.length > 0 || Object.values(steps).some((on) => !on);

  return {
    id: uuid(),
    dossierId,
    anomalies,
    analyzedAt: new Date(),
    durationMs: Date.now() - start,
    llmUsed: true,
    providerType: config.provider,
    stats: {
      elementsAnalyzed: elements.length,
      linksAnalyzed: links.length,
      temporalChecks: temporal.length,
      graphChecks: graph.length,
      llmCalls: totalLLMCalls,
    },
    ...(llmFailures.length > 0 && { llmFailures }),
    ...(narrowed && { options }),
  };
}

// ─── Estimate (no request sent) ────────────────────────────

export interface StepEstimate {
  /** Requests the step would send */
  requests: number;
  /** Characters of data and instructions, all requests together */
  chars: number;
  /** First batch as it would go out (pseudonymized with `sanitizeMap`), data only */
  sample: string;
}

/**
 * What the LLM coherence steps would send, computed with the same batching
 * as the run: shown before launch so a large dossier can be narrowed first.
 */
export async function estimateCoherenceSteps(
  config: SynapseConfig,
  dossierId: string,
  options: AdvancedAnalysisOptions,
  /** Pseudonymize the samples as the run would (privacy preview) */
  forPreview = false,
): Promise<Partial<Record<'duplicates' | 'factual' | 'synthesis', StepEstimate>>> {
  const neurone = useNeuroneStore.getState();
  const sanitizeMap = forPreview && isRemoteEndpoint(config) && neurone.sanitizationEnabled
    ? buildSanitizeMap(buildGraphContext(dossierId), neurone.sanitizationMode)
    : null;
  const excluded: ReadonlySet<string> = new Set(options.excludedTypes);
  const elements = getElements(dossierId, excluded);
  const out: Partial<Record<'duplicates' | 'factual' | 'synthesis', StepEstimate>> = {};
  const clean = (t: string) => (sanitizeMap ? sanitizeText(t, sanitizeMap) : t);

  if (options.steps.duplicates && elements.length >= 2) {
    const { chunks, promptChars } = await planDuplicateChunks(config, elements);
    const texts = chunks.map((c) => {
      const refs = buildRefs(c.items);
      return c.items.map((el: any) => duplicateLine(el, refs.refOf.get(el.id)!)).join('\n\n');
    });
    out.duplicates = {
      requests: chunks.length,
      chars: texts.reduce((n, t) => n + t.length + promptChars, 0),
      sample: texts[0] ? clean(texts[0]) : '',
    };
  }
  if (options.steps.factual && elements.length > 0) {
    const plan = await planFactualChunks(config, elements, getLinks(dossierId, excluded));
    if (plan) {
      const texts = plan.chunks.map((c) => factualBatchText(plan.render(c)));
      out.factual = {
        requests: plan.chunks.length,
        chars: texts.reduce((n, t) => n + t.length + plan.promptChars, 0),
        sample: texts[0] ? clean(texts[0]) : '',
      };
    }
  }
  // The synthesis words the anomalies found: one request, known only after the others
  if (options.steps.synthesis) out.synthesis = { requests: 1, chars: 0, sample: '' };
  return out;
}
