// ─── Passages from MarkNeurone ───────────────────────────────
//
// With MarkNeurone installed (ZN 2.64+, service 'mark-neurone:anchors'), an
// accepted element, link or event gets as source the passage of the
// document it was read in, `[PV.pdf p.3](mn:…)`, which replaces the link to
// the whole document. MarkNeurone finds the passage itself and records the
// highlight; when it finds none, the document link stays. Without
// MarkNeurone, nothing changes.

import { getHostAPI } from '../hostAPI.ts';
import type { ExtractionSource } from '../types/neurone.ts';
import { appendSources } from '../utils/sourceAnchors.ts';

export const ANCHORS_SERVICE = 'mark-neurone:anchors';

/** How the analyst accepted: one by one ('validated') or all at once ('suggested', checked later in MarkNeurone). */
export interface PassageContext {
  source: ExtractionSource | null;
  status: 'validated' | 'suggested';
}

export interface PassageTarget {
  kind: 'element' | 'event' | 'link';
  /** Element, link, or the event's element. */
  targetId: string;
  /** Name of the element (or the event's), or the link's two ends. */
  names: string[];
  /** Event date as extracted. */
  date?: string;
  eventIds?: Record<string, string>;
  linkEnds?: [string, string];
}

interface AnchorResult {
  sourcePart: string;
  annotationId: string;
  page: number;
}

interface MarkAnchorsV1 {
  version: number;
  anchorPassage(req: {
    dossierId: string;
    documentHash: string;
    kind: PassageTarget['kind'];
    text: string;
    otherName?: string;
    date?: string;
    hint?: { page: number; start: number; end: number };
    targetId: string;
    eventIds?: Record<string, string>;
    linkEnds?: [string, string];
    status: PassageContext['status'];
  }): Promise<AnchorResult | null>;
}

const CONTENT_HASH_RE = /^[0-9a-f]{64}$/i;

function anchorsService(): MarkAnchorsV1 | null {
  try {
    const service = getHostAPI().pluginServices?.get<MarkAnchorsV1>(ANCHORS_SERVICE);
    return service && service.version >= 1 ? service : null;
  } catch {
    return null;
  }
}

/**
 * The source with the passages MarkNeurone found in `texts` (documents of the
 * extraction that mention the item), or null when there is nothing to change
 * (MarkNeurone missing, no passage found).
 */
export async function withPassages(
  current: string | null | undefined,
  ctx: PassageContext | undefined,
  target: PassageTarget,
  texts: ExtractionSource['texts'],
): Promise<string | null> {
  const anchors = ctx ? anchorsService() : null;
  const dossierId = getHostAPI().stores.useDossierStore.getState().currentDossier?.id as string | undefined;
  const [text, otherName] = target.names;
  if (!ctx || !anchors || !dossierId || !text) return null;
  const parts: string[] = [];
  const supersede: string[] = [];
  for (const t of texts) {
    // Only files: a note has no passage to open.
    if (!t.sourceKey || !CONTENT_HASH_RE.test(t.sourceKey)) continue;
    try {
      const found = await anchors.anchorPassage({
        dossierId,
        documentHash: t.sourceKey,
        kind: target.kind,
        text,
        ...(otherName ? { otherName } : {}),
        ...(target.date ? { date: target.date } : {}),
        ...(t.range ? { hint: t.range } : {}),
        targetId: target.targetId,
        ...(target.eventIds ? { eventIds: target.eventIds } : {}),
        ...(target.linkEnds ? { linkEnds: target.linkEnds } : {}),
        status: ctx.status,
      });
      if (found) {
        parts.push(found.sourcePart);
        supersede.push(t.sourceKey);
      }
    } catch (err) {
      console.warn('[OneNeurone] MarkNeurone passage lookup failed', err);
    }
  }
  if (!parts.length) return null;
  const next = appendSources(current, parts, { supersede });
  return next === (current ?? '') ? null : next;
}

// ─── Extraction asked from MarkNeurone's reader ──────────────

export const EXTRACTION_SERVICE = 'oneneurone:extraction';

export interface ReaderDocument {
  label: string;
  /** SHA-256 of the document. */
  documentHash: string;
  /** Elements that carry the document. */
  elementIds: string[];
  /** Text of each page, as MarkNeurone reads it. */
  pages: string[];
  /** Only this part of the document (a selection). */
  range?: { page: number; start: number; end: number };
}

/** The extraction source for documents handed over by the reader. */
export function readerSource(documents: ReaderDocument[]): ExtractionSource {
  const texts: ExtractionSource['texts'] = [];
  const elementIds = new Set<string>();
  for (const d of documents) {
    if (!Array.isArray(d.pages) || typeof d.documentHash !== 'string') continue;
    d.elementIds?.forEach((id) => elementIds.add(id));
    const range = d.range && d.pages[d.range.page - 1] !== undefined ? d.range : undefined;
    const content = range
      ? d.pages[range.page - 1].slice(range.start, range.end)
      : d.pages.filter((p) => p.trim()).join('\n\n');
    if (!content.trim()) continue;
    texts.push({ elementLabel: d.label || 'document', content, sourceKey: d.documentHash, ...(range ? { range } : {}) });
  }
  return { elementIds: [...elementIds], texts };
}
