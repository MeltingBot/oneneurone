// ─── Context Builder Service ────────────────────────────────
//
// Serializes the investigation graph into rich JSON context
// for LLM consumption. Reads ZN stores (read-only).
//
// Includes: investigation metadata, elements (with events,
// properties, sources, extracted text), links (with properties,
// dates, sources), comments, graph metrics, unified timeline.

import { getHostAPI } from '../hostAPI.ts';
import { formatLocalDate, formatPropertyValue } from '../utils/dateFormat.ts';
import type { Property } from 'zeroneurone-app/src/types/index.ts';
import type {
  GraphContext,
  ContextProfile,
  SerializedElement,
  SerializedLink,
  SerializedComment,
  GraphMetrics,
  TimelineEntry,
  SerializedEvent,
  EventsSummary,
} from '../types/neurone.ts';

// ─── Per-entity caps (build-time) ───────────────────────────
// Prevents token blow-up on entities with thousands of events
// (e.g. 30k GPS points from forensic imports).
const MAX_EVENTS_PER_ENTITY = 50;
const MAX_EXTRACTED_TEXTS_PER_ENTITY = 3;

// ─── Helpers ────────────────────────────────────────────────

export function fmtDate(d: Date | null): string | null {
  if (!d) return null;
  return formatLocalDate(d);
}

function fmtDateRange(
  dr: { start: Date | null; end: Date | null } | null,
): { start: string; end: string } | null {
  if (!dr || (!dr.start && !dr.end)) return null;
  return {
    start: dr.start ? formatLocalDate(dr.start) : '',
    end: dr.end ? formatLocalDate(dr.end) : '',
  };
}

export function fmtProps(
  props: Property[],
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  for (const p of props) {
    if (p.value == null) continue;
    out[p.key] = formatPropertyValue(p);
  }
  return out;
}

// ─── Events sampling + summary ──────────────────────────────

/** Evenly-spaced sample by date. Preserves first and last event. */
function sampleEvents<T extends { date: Date }>(events: T[], cap: number): T[] {
  if (events.length <= cap) return events;
  const sorted = [...events].sort((a, b) => a.date.getTime() - b.date.getTime());
  const stride = (sorted.length - 1) / (cap - 1);
  const picked: T[] = [];
  for (let i = 0; i < cap; i++) {
    picked.push(sorted[Math.round(i * stride)]!);
  }
  return picked;
}

/** Compute date range + geo span over raw events. Returns undefined if empty. */
function summarizeRawEvents(
  events: Array<{ date: Date; geo?: { lat: number; lng: number } }>,
  sampledCount: number,
): EventsSummary | undefined {
  if (events.length === 0) return undefined;

  const summary: EventsSummary = {
    totalCount: events.length,
    sampledCount,
  };

  const dates = events
    .map((ev) => ev.date)
    .filter((d): d is Date => d instanceof Date && !isNaN(d.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());
  if (dates.length > 0) {
    summary.dateRange = {
      start: formatLocalDate(dates[0]!),
      end: formatLocalDate(dates[dates.length - 1]!),
    };
  }

  const geoPoints = events
    .map((ev) => ev.geo)
    .filter((g): g is { lat: number; lng: number } => g != null);
  if (geoPoints.length > 0) {
    const avgLat = geoPoints.reduce((s, g) => s + g.lat, 0) / geoPoints.length;
    const avgLng = geoPoints.reduce((s, g) => s + g.lng, 0) / geoPoints.length;
    const lats = geoPoints.map((g) => g.lat);
    const lngs = geoPoints.map((g) => g.lng);
    const latSpanKm = (Math.max(...lats) - Math.min(...lats)) * 111;
    const lngSpanKm =
      (Math.max(...lngs) - Math.min(...lngs)) * 111 * Math.cos((avgLat * Math.PI) / 180);
    summary.geoSpan = {
      centerLat: Math.round(avgLat * 10000) / 10000,
      centerLng: Math.round(avgLng * 10000) / 10000,
      spanKm: Math.round(Math.sqrt(latSpanKm ** 2 + lngSpanKm ** 2)),
    };
  }

  return summary;
}

// ─── Build context ──────────────────────────────────────────

// ─── Context memoization ────────────────────────────────────
//
// Serializing the whole dossier costs O(graph) plus a full JSON.stringify for
// the token estimate, and callers ask for the same context repeatedly (every
// dialogue turn, every modal render). Cache the result and invalidate on any
// change to the underlying stores.
//
// Invalidation is deliberately paranoid: the Zustand stores replace their
// arrays on every mutation, so reference identity alone would do — the counts
// and latest timestamp are there to catch an in-place mutation that somehow
// kept the array reference.

interface ContextCacheEntry {
  key: string;
  elementsRef: unknown;
  linksRef: unknown;
  assetsRef: unknown;
  dossierRef: unknown;
  commentsRef: unknown;
  clustersRef: unknown;
  centralityRef: unknown;
  bridgesRef: unknown;
  isolatedRef: unknown;
  stamp: number;
  context: GraphContext;
}

const CONTEXT_CACHE_LIMIT = 4;
const _contextCache: ContextCacheEntry[] = [];

function latestStamp(rows: any[]): number {
  let max = 0;
  for (const r of rows) {
    const t = r.updatedAt ? new Date(r.updatedAt).getTime() : 0;
    if (t > max) max = t;
  }
  return max;
}

/** Drop every memoized context. Exposed for tests and for callers that know
 *  they changed the graph outside the stores. */
export function invalidateGraphContextCache(): void {
  _contextCache.length = 0;
}

/** Elements hidden by hand in ZN */
function getHiddenElementIds(): Set<string> {
  const hidden = getHostAPI().stores.useViewStore?.getState().hiddenElementIds;
  return hidden instanceof Set ? hidden : new Set();
}

/**
 * Elements the ZN views show, or null when nothing narrows them: those kept
 * by the filters panel and by the query applied on the canvas (ZN 2.71+).
 * Older hosts: the elements found by the query alone (ZN already adds the
 * ends of the links found).
 */
export function getActiveQueryFilter(): Set<string> | null {
  const filterOutcome = getHostAPI().filterOutcome;
  if (filterOutcome) {
    const { total, shownIds } = filterOutcome();
    return shownIds.length > 0 && shownIds.length < total ? new Set(shownIds) : null;
  }
  const useQueryStore = getHostAPI().stores.useQueryStore;
  if (!useQueryStore) return null;
  const { isFilterActive, matchingElementIds, matchingLinkIds } = useQueryStore.getState();
  if (!isFilterActive) return null;
  const ids = new Set<string>(matchingElementIds ?? []);
  // Older hosts did not add the ends of the links found
  if (matchingLinkIds?.size > 0) {
    for (const l of getHostAPI().stores.useDossierStore.getState().links) {
      if (matchingLinkIds.has(l.id)) { ids.add(l.fromId); ids.add(l.toId); }
    }
  }
  return ids.size > 0 ? ids : null;
}

/** Members of the open canvas tab(s); null on the "All" view or on hosts without tabs. */
export function getActiveTabMembers(): Set<string> | null {
  const useTabStore = getHostAPI().stores.useTabStore;
  if (!useTabStore) return null;
  const { activeTabId, memberSet } = useTabStore.getState();
  return activeTabId != null && memberSet instanceof Set ? memberSet : null;
}

interface ViewScope {
  /** Elements sent: those shown, inside the open tab */
  kept: Set<string>;
  /** Elements kept by the filters or the query; null when only the tab narrows */
  focus: Set<string> | null;
  /** Links found by the applied query; null: every link between the elements sent */
  links: Set<string> | null;
}

/** Links found by the query applied on the canvas; null when it found none */
function getQueryMatchedLinks(): Set<string> | null {
  const useQueryStore = getHostAPI().stores.useQueryStore;
  if (!useQueryStore) return null;
  const { isFilterActive, matchingElementIds, matchingLinkIds } = useQueryStore.getState();
  if (!isFilterActive || !(matchingElementIds?.size > 0)) return null;
  return matchingLinkIds instanceof Set && matchingLinkIds.size > 0 ? matchingLinkIds : null;
}

/**
 * What the ZN views narrow the analyses to: exactly the elements shown — the
 * open tab without the elements hidden by hand, then the filters and the
 * query. The links sent are those the query found, or else those between
 * them, as the canvas shows them.
 * Null when nothing narrows the views (whole dossier).
 */
function resolveViewScope(candidates: any[]): ViewScope | null {
  const tab = getActiveTabMembers();
  let queryIds = getActiveQueryFilter();
  const hidden = getHiddenElementIds();
  const inScope = new Set<string>();
  let hiddenDropped = false;
  for (const e of candidates) {
    if (tab && !tab.has(e.id)) continue;
    if (hidden.has(e.id)) { hiddenDropped = true; continue; }
    inScope.add(e.id);
  }
  if (!tab && !queryIds && !hiddenDropped) return null;
  // ZN counts the members of an open tab as "shown": not a filter in itself
  if (queryIds) {
    let all = true;
    for (const id of inScope) if (!queryIds.has(id)) { all = false; break; }
    if (all) queryIds = null;
  }
  if (!queryIds) return { kept: inScope, focus: null, links: null };
  const kept = new Set<string>();
  for (const id of inScope) if (queryIds.has(id)) kept.add(id);
  return { kept, focus: queryIds, links: getQueryMatchedLinks() };
}

function dossierElements(dossierId: string): any[] {
  return getHostAPI().stores.useDossierStore.getState().elements.filter((e: any) =>
    (e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId) &&
    !e.isGroup && !e.isAnnotation);
}

/**
 * Elements the analyses cover (open tab, filters, query); null for the whole
 * dossier. Same scope as buildGraphContext(…, 'query').
 */
export function getScopedElementIds(dossierId: string): Set<string> | null {
  const scope = resolveViewScope(dossierElements(dossierId));
  return scope ? scope.kept : null;
}

/**
 * Elements and links the analyses cover: the elements shown, and the links
 * the query found (null = every link between two shown elements). Both null
 * for the whole dossier. Same scope as buildGraphContext(…, 'query').
 */
export function getScopedGraph(dossierId: string): { elementIds: Set<string> | null; linkIds: Set<string> | null } {
  const scope = resolveViewScope(dossierElements(dossierId));
  return { elementIds: scope ? scope.kept : null, linkIds: scope?.links ?? null };
}

/**
 * What the open tab, the ZN filters and the query send to the Neurone: the
 * number of elements and links sent. Null when nothing narrows the views.
 */
export function getQueryScopeSummary(dossierId: string): { elements: number; links: number } | null {
  const scope = resolveViewScope(dossierElements(dossierId));
  if (!scope) return null;
  let links = 0;
  for (const l of getHostAPI().stores.useDossierStore.getState().links) {
    if ((l.dossierId === dossierId || l.dossierId === '' || l.investigationId === dossierId) &&
      scope.kept.has(l.fromId) && scope.kept.has(l.toId) &&
      (!scope.links || scope.links.has(l.id))) links++;
  }
  return { elements: scope.kept.size, links };
}

/**
 * - `full`: the whole dossier
 * - `selection`: the selected elements
 * - `query`: the elements and links shown by the ZN views (open tab,
 *   filters, query); the whole dossier when nothing narrows them
 */
export type ContextScope = 'full' | 'selection' | 'query';

export function buildGraphContext(
  dossierId: string,
  scope: ContextScope = 'full',
): GraphContext {
  const { useDossierStore, useSelectionStore, useInsightsStore } = getHostAPI().stores;
  const store = useDossierStore.getState();
  const { selectedElementIds } = useSelectionStore.getState();
  const insights = useInsightsStore.getState();
  const viewScope = scope === 'query'
    ? resolveViewScope(dossierElements(dossierId))
    : null;

  const cacheKey = scope === 'selection'
    ? `${dossierId}|selection|${[...selectedElementIds].sort().join(',')}`
    : viewScope
      ? `${dossierId}|query|${[...viewScope.kept].sort().join(',')}|${viewScope.focus ? [...viewScope.focus].sort().join(',') : ''}|${viewScope.links ? [...viewScope.links].sort().join(',') : ''}`
      : `${dossierId}|full`;
  const stamp = Math.max(latestStamp(store.elements), latestStamp(store.links));
  const cacheIndex = _contextCache.findIndex(
    (e) => e.key === cacheKey
      && e.elementsRef === store.elements
      && e.linksRef === store.links
      && e.assetsRef === store.assets
      && e.dossierRef === store.currentDossier
      && e.commentsRef === store.comments
      && e.clustersRef === insights.clusters
      && e.centralityRef === insights.centrality
      && e.bridgesRef === insights.bridges
      && e.isolatedRef === insights.isolated
      && e.stamp === stamp,
  );
  if (cacheIndex !== -1) {
    // Move to front (most-recently-used)
    const [hit] = _contextCache.splice(cacheIndex, 1);
    _contextCache.unshift(hit);
    return hit.context;
  }

  // ─── Dossier metadata ──────────────────────────────────
  const inv = store.currentDossier;
  const dossier = {
    name: inv?.name ?? '',
    description: inv?.description ?? '',
    startDate: inv?.startDate ? fmtDate(inv.startDate) : null,
    tags: inv?.tags ?? [],
  };

  // ─── Filter elements ────────────────────────────────────
  let targetElements = store.elements.filter(
    (e: any) =>
      (e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId) &&
      !e.isGroup &&
      !e.isAnnotation,
  );

  if (scope === 'selection' && selectedElementIds.size > 0) {
    targetElements = targetElements.filter((e: any) =>
      selectedElementIds.has(e.id),
    );
  }
  let queryFocus: string[] | undefined;
  if (viewScope) {
    const { kept, focus } = viewScope;
    targetElements = targetElements.filter((e: any) => kept.has(e.id));
    if (focus) {
      queryFocus = targetElements
        .filter((e: any) => focus.has(e.id))
        .map((e: any) => e.label);
    }
  }

  const targetIds = new Set(targetElements.map((e: any) => e.id));
  const labelMap = new Map(targetElements.map((e: any) => [e.id, e.label]));

  // ─── Filter links ───────────────────────────────────────
  const targetLinks = store.links.filter(
    (l: any) =>
      (l.dossierId === dossierId || l.dossierId === '' || l.investigationId === dossierId) &&
      targetIds.has(l.fromId) &&
      targetIds.has(l.toId) &&
      (!viewScope?.links || viewScope.links.has(l.id)),
  );

  // ─── Asset extracted text lookup (capped per entity) ────
  const assetsById = new Map<string, any>(store.assets.map((a: any) => [a.id, a]));
  const assetTextMap = new Map<string, { texts: string[]; omitted: number }>();
  for (const el of targetElements) {
    if (el.assetIds.length === 0) continue;
    const texts: string[] = [];
    let collected = 0;
    for (const aid of el.assetIds) {
      const asset = assetsById.get(aid);
      if (asset?.extractedText) {
        collected++;
        if (texts.length < MAX_EXTRACTED_TEXTS_PER_ENTITY) {
          texts.push(asset.extractedText.slice(0, 800));
        }
      }
    }
    if (texts.length > 0) {
      assetTextMap.set(el.id, {
        texts,
        omitted: Math.max(0, collected - MAX_EXTRACTED_TEXTS_PER_ENTITY),
      });
    }
  }

  // ─── Pre-sample events per entity (capped) ──────────────
  // Stored here so both element serialization AND unified timeline
  // work on the same sampled set (no duplication of raw blow-up).
  const sampledEventsByEl = new Map<string, { sampled: any[]; summary?: EventsSummary }>();
  for (const el of targetElements) {
    const raw: any[] = el.events ?? [];
    if (raw.length === 0) {
      sampledEventsByEl.set(el.id, { sampled: [] });
      continue;
    }
    if (raw.length <= MAX_EVENTS_PER_ENTITY) {
      sampledEventsByEl.set(el.id, { sampled: raw });
      continue;
    }
    const sampled = sampleEvents(raw, MAX_EVENTS_PER_ENTITY);
    const summary = summarizeRawEvents(raw, sampled.length);
    sampledEventsByEl.set(el.id, { sampled, summary });
  }

  // ─── Serialize elements ─────────────────────────────────
  const serializedElements: SerializedElement[] = targetElements.map((e: any) => {
    const pack = sampledEventsByEl.get(e.id) ?? { sampled: [] as any[] };
    const events: SerializedEvent[] = pack.sampled.map((ev: any) => ({
      date: formatLocalDate(ev.date),
      ...(ev.dateEnd && { dateEnd: formatLocalDate(ev.dateEnd) }),
      label: ev.label,
      description: ev.description ?? '',
      ...(ev.source && { source: ev.source }),
      ...(ev.geo && { geo: ev.geo }),
    }));
    const textPack = assetTextMap.get(e.id);

    return {
      id: e.id.slice(-6),
      label: e.label,
      tags: e.tags,
      properties: fmtProps(e.properties),
      confidence: e.confidence,
      source: e.source || '',
      date: fmtDate(e.date),
      dateRange: fmtDateRange(e.dateRange),
      notes: e.notes || '',
      events,
      extractedTexts: textPack?.texts ?? [],
      ...(pack.summary && { eventsSummary: pack.summary }),
      ...(textPack && textPack.omitted > 0 && { extractedTextsOmitted: textPack.omitted }),
    };
  });

  // ─── Serialize links ────────────────────────────────────
  const serializedLinks: SerializedLink[] = targetLinks.map((l: any) => ({
    id: l.id.slice(-6),
    from: labelMap.get(l.fromId) ?? l.fromId.slice(-6),
    to: labelMap.get(l.toId) ?? l.toId.slice(-6),
    label: l.label,
    tags: l.tags,
    properties: fmtProps(l.properties),
    direction: l.direction,
    confidence: l.confidence,
    source: l.source || '',
    date: fmtDate(l.date),
    dateRange: fmtDateRange(l.dateRange),
    notes: l.notes || '',
  }));

  // ─── Comments ───────────────────────────────────────────
  let comments: SerializedComment[] | undefined;
  if (store.comments.length > 0) {
    const relevant = store.comments.filter(
      (c: any) =>
        (c.dossierId === dossierId || c.dossierId === '' || c.investigationId === dossierId) &&
        (targetIds.has(c.targetId) ||
          targetLinks.some((l: any) => l.id === c.targetId)),
    );
    if (relevant.length > 0) {
      comments = relevant.map((c: any) => ({
        target:
          labelMap.get(c.targetId) ??
          targetLinks.find((l: any) => l.id === c.targetId)?.label ??
          c.targetId.slice(-6),
        author: c.authorName,
        content: c.content,
        resolved: c.resolved,
      }));
    }
  }

  // ─── Graph metrics ──────────────────────────────────────
  let metrics: GraphMetrics | undefined;
  if (
    insights.clusters.length > 0 ||
    insights.centrality.length > 0 ||
    insights.bridges.length > 0 ||
    insights.isolated.length > 0
  ) {
    metrics = {};
    if (insights.clusters.length > 0) {
      metrics.clusters = insights.clusters.map((c: any) => ({
        id: c.id,
        size: c.size,
        memberLabels: c.elementIds
          .map((id: any) => labelMap.get(id))
          .filter((l: any): l is string => l != null),
      }));
    }
    if (insights.centrality.length > 0) {
      // Only the nodes in scope: those outside a selection or a query filter
      // would otherwise come out as bare ids
      metrics.centralNodes = insights.centrality
        .filter((c: any) => labelMap.has(c.elementId))
        .slice(0, 10)
        .map((c: any) => ({
          label: labelMap.get(c.elementId),
          score: Math.round(c.score * 100) / 100,
        }));
    }
    if (insights.bridges.length > 0) {
      metrics.bridges = insights.bridges
        .map((id: any) => labelMap.get(id))
        .filter((l: any): l is string => l != null);
    }
    if (insights.isolated.length > 0) {
      metrics.isolated = insights.isolated
        .map((id: any) => labelMap.get(id))
        .filter((l: any): l is string => l != null);
    }
  }

  // ─── Unified timeline ───────────────────────────────────
  const timeline: TimelineEntry[] = [];

  for (const e of targetElements) {
    if (e.date) {
      timeline.push({
        date: fmtDate(e.date)!,
        label: e.label,
        type: 'element',
        description: e.notes ? e.notes.slice(0, 80) : '',
      });
    }
    // Use the already-sampled events — avoids re-blowing up on 30k+ entries.
    const sampled = sampledEventsByEl.get(e.id)?.sampled ?? [];
    for (const ev of sampled) {
      timeline.push({
        date: formatLocalDate(ev.date),
        ...(ev.dateEnd && {
          dateEnd: formatLocalDate(ev.dateEnd),
        }),
        label: `${e.label}: ${ev.label}`,
        type: 'event',
        description: ev.description ?? '',
      });
    }
  }

  for (const l of targetLinks) {
    if (l.date) {
      const fromLabel = labelMap.get(l.fromId) ?? '?';
      const toLabel = labelMap.get(l.toId) ?? '?';
      timeline.push({
        date: fmtDate(l.date)!,
        label: `${fromLabel} → ${toLabel}: ${l.label}`,
        type: 'link',
        description: l.notes ? l.notes.slice(0, 80) : '',
      });
    }
  }

  timeline.sort((a, b) => a.date.localeCompare(b.date));

  // ─── Assemble ───────────────────────────────────────────
  const context: GraphContext = {
    dossier,
    elements: serializedElements,
    links: serializedLinks,
    ...(comments && { comments }),
    ...(metrics && { metrics }),
    ...(timeline.length > 0 && { timeline }),
    ...(queryFocus && { queryFocus, _matchedLabels: queryFocus }),
    tokenEstimate: 0,
  };

  context.tokenEstimate = estimateTokens(JSON.stringify(context));

  _contextCache.unshift({
    key: cacheKey,
    elementsRef: store.elements,
    linksRef: store.links,
    assetsRef: store.assets,
    dossierRef: store.currentDossier,
    commentsRef: store.comments,
    clustersRef: insights.clusters,
    centralityRef: insights.centrality,
    bridgesRef: insights.bridges,
    isolatedRef: insights.isolated,
    stamp,
    context,
  });
  if (_contextCache.length > CONTEXT_CACHE_LIMIT) _contextCache.length = CONTEXT_CACHE_LIMIT;

  return context;
}

// ─── Query-scoped context (for small models) ────────────────

/** Extract words from user query that might match entity names */
function extractQueryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[?!.,;:'"()]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3)
    // Filter out common French stop words
    .filter((w) => !STOP_WORDS.has(w));
}

const STOP_WORDS = new Set([
  'les', 'des', 'une', 'dans', 'pour', 'avec', 'sur', 'par', 'est',
  'sont', 'que', 'qui', 'quoi', 'comment', 'entre', 'cette', 'tous',
  'tout', 'quel', 'quelle', 'quels', 'quelles', 'peut', 'ont', 'fait',
  'faire', 'plus', 'aussi', 'mais', 'alors', 'donc',
]);

/**
 * Build a scoped context focusing on entities matching the user query.
 * Returns a full context with all entity labels in the index,
 * but only detailed sections for matched entities + their 1-hop neighbors.
 */
export function buildScopedContext(
  dossierId: string,
  query: string,
  scope: ContextScope = 'full',
): GraphContext {
  const fullContext = buildGraphContext(dossierId, scope);
  // The query filter is already the scope the user chose
  if (fullContext.queryFocus) return fullContext;
  const terms = extractQueryTerms(query);

  if (terms.length === 0) return fullContext;

  // Find matching elements: search label, tags, properties, notes, events
  const matchedLabels = new Set<string>();
  for (const el of fullContext.elements) {
    const searchable = [
      el.label,
      ...el.tags,
      ...Object.entries(el.properties).flatMap(([k, v]) => [k, String(v ?? '')]),
      el.notes,
      el.source,
      el.date ?? '',
      ...el.events.flatMap((ev) => [ev.label, ev.description, ev.date, ev.dateEnd ?? '']),
      ...el.extractedTexts,
    ].join(' ').toLowerCase();
    if (terms.some((t) => searchable.includes(t))) {
      matchedLabels.add(el.label);
    }
  }

  // Also match links: if a link label/notes/properties match query terms,
  // include both connected entities.
  for (const link of fullContext.links) {
    const searchable = [
      link.label,
      link.notes,
      ...Object.values(link.properties).map(String),
    ].join(' ').toLowerCase();
    if (terms.some((t) => searchable.includes(t))) {
      matchedLabels.add(link.from);
      matchedLabels.add(link.to);
    }
  }

  // If no matches, return full context
  if (matchedLabels.size === 0) return fullContext;

  // Add 1-hop neighbors via links
  const neighborLabels = new Set(matchedLabels);
  for (const link of fullContext.links) {
    if (matchedLabels.has(link.from)) neighborLabels.add(link.to);
    if (matchedLabels.has(link.to)) neighborLabels.add(link.from);
  }

  // Filter elements and links to scope
  const scopedElements = fullContext.elements.filter((e) =>
    neighborLabels.has(e.label),
  );
  const scopedLinks = fullContext.links.filter(
    (l) => neighborLabels.has(l.from) && neighborLabels.has(l.to),
  );

  const scopedContext: GraphContext = {
    ...fullContext,
    elements: scopedElements,
    links: scopedLinks,
    _matchedLabels: [...matchedLabels],
    tokenEstimate: 0,
  };
  scopedContext.tokenEstimate = estimateTokens(JSON.stringify(scopedContext));
  return scopedContext;
}

// ─── Compact context for JSON format ────────────────────────
// Strips empty/null fields to reduce token count by ~30%.

function compactElement(e: SerializedElement, profile: ContextProfile): Record<string, unknown> {
  // Analysis profile: pattern detection works on structure, links, dates
  // and metrics — long notes and document excerpts are dead weight.
  const isAnalysis = profile === 'analysis';
  const o: Record<string, unknown> = { id: e.id, label: e.label };
  if (e.tags.length > 0) o.tags = e.tags;
  const props = Object.fromEntries(Object.entries(e.properties).filter(([, v]) => v != null && v !== ''));
  if (Object.keys(props).length > 0) o.properties = props;
  if (e.confidence != null) o.confidence = e.confidence;
  if (e.source) o.source = e.source;
  if (e.date) o.date = e.date;
  if (e.dateRange) o.dateRange = e.dateRange;
  if (e.notes) o.notes = truncate(stripMd(e.notes), isAnalysis ? 150 : 300);
  if (e.events.length > 0) o.events = e.events;
  if (e.eventsSummary) o.eventsSummary = e.eventsSummary;
  if (!isAnalysis) {
    if (e.extractedTextsOmitted) o.extractedTextsOmitted = e.extractedTextsOmitted;
    if (e.extractedTexts.length > 0) o.extractedTexts = e.extractedTexts.map((t) => truncate(t, 500));
  }
  return o;
}

function compactLink(l: SerializedLink): Record<string, unknown> {
  const o: Record<string, unknown> = { from: l.from, to: l.to, label: l.label };
  if (l.tags.length > 0) o.tags = l.tags;
  const props = Object.fromEntries(Object.entries(l.properties).filter(([, v]) => v != null && v !== ''));
  if (Object.keys(props).length > 0) o.properties = props;
  if (l.confidence != null) o.confidence = l.confidence;
  if (l.source) o.source = l.source;
  if (l.date) o.date = l.date;
  if (l.dateRange) o.dateRange = l.dateRange;
  if (l.notes) o.notes = truncate(stripMd(l.notes), 200);
  return o;
}

function compactContext(ctx: GraphContext, profile: ContextProfile): Record<string, unknown> {
  const o: Record<string, unknown> = {
    dossier: ctx.dossier,
    elements: ctx.elements.map((e) => compactElement(e, profile)),
    links: ctx.links.map(compactLink),
  };
  if (ctx.queryFocus) o.filter = `${ctx.queryFocus.length} entités affichées dans ZeroNeurone, seules fournies`;
  if (ctx.comments && ctx.comments.length > 0) o.comments = ctx.comments;
  if (ctx.metrics) o.metrics = ctx.metrics;
  // timeline omitted in JSON — events already inline per element
  return o;
}

// ─── Token estimation ───────────────────────────────────────

export function estimateTokens(text: string): number {
  // 3.5 chars/token: le francais tourne a ~3.4-3.6 sur les tokenizers
  // courants (cl100k, Claude) — chars/4 sous-estimait de ~15%.
  return Math.ceil(text.length / 3.5);
}

// ─── Serialization ──────────────────────────────────────────

export interface SerializeOptions {
  /** Full context used to build the complete entity index (when context is scoped). */
  fullContext?: GraphContext;
  /** Override the default per-format char budget. */
  maxChars?: number;
  /** Task-family detail profile (default 'dialogue' = full detail). */
  profile?: ContextProfile;
  /** Filled by the readable format: entities left out to stay within maxChars. */
  stats?: { omitted: number };
}

export function serializeContext(
  context: GraphContext,
  format: 'text' | 'json' | 'browser' = 'text',
  optionsOrFullContext?: SerializeOptions | GraphContext,
): string {
  // Backward-compat: second arg used to be `fullContext` directly.
  const options: SerializeOptions =
    optionsOrFullContext && 'elements' in optionsOrFullContext
      ? { fullContext: optionsOrFullContext as GraphContext }
      : (optionsOrFullContext as SerializeOptions) ?? {};
  const profile = options.profile ?? 'dialogue';

  if (format === 'json') return JSON.stringify(compactContext(context, profile));
  if (format === 'browser') return serializeBrowser(context, options.maxChars);
  return serializeReadable(context, options.fullContext, options.maxChars, profile, options.stats);
}

/**
 * serializeContext within a size: the readable text is cut to `maxChars`
 * (most central entities first); JSON, which cannot be cut, switches to the
 * readable text when it is larger. `options.maxChars` lowers the size further
 * (dialogue: its context goes out again with every message).
 */
export function serializeContextWithin(
  context: GraphContext,
  format: 'text' | 'json' | 'browser',
  options: SerializeOptions,
  maxChars: number,
): { text: string; trim: ContextTrim | null } {
  if (format === 'browser') return { text: serializeContext(context, 'browser', options), trim: null };
  if (format === 'json') {
    const json = serializeContext(context, 'json', options);
    if (json.length <= maxChars) return { text: json, trim: null };
  }
  const stats = { omitted: 0 };
  const text = serializeContext(context, 'text', {
    ...options,
    fullContext: options.fullContext ?? context,
    maxChars: options.maxChars != null ? Math.min(maxChars, options.maxChars) : maxChars,
    stats,
  });
  return {
    text,
    trim: stats.omitted > 0 ? { omitted: stats.omitted, total: context.elements.length } : null,
  };
}

/** Context without the elements whose type (first tag) is excluded, nor their links. */
export function withoutContextTypes(context: GraphContext, excludedTypes: string[]): GraphContext {
  if (excludedTypes.length === 0) return context;
  const excluded = new Set(excludedTypes);
  const elements = context.elements.filter((e) => !excluded.has(e.tags[0] ?? ''));
  const kept = new Set(elements.map((e) => e.label));
  return {
    ...context,
    elements,
    links: context.links.filter((l) => kept.has(l.from) && kept.has(l.to)),
    ...(context.queryFocus && { queryFocus: context.queryFocus.filter((label) => kept.has(label)) }),
  };
}

/** Elements left out of a request so that it fits the model window. */
export interface ContextTrim {
  omitted: number;
  total: number;
}

function stripMd(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    .replace(/\n{2,}/g, ' | ')
    .replace(/\n/g, ' ')
    .trim();
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + '...';
}

// ─── Ultra-compact serialization for small browser models ───
//
// Two-tier detail: matched entities (full) vs 1-hop neighbors (minimal).
// Budget-aware: stops adding neighbors when approaching MAX_BROWSER_CHARS.
// Format: one line per entity, pipes as separators.

const MAX_BROWSER_CHARS = 6000; // ~1500 tokens — leaves room for prompt + output

function serializeBrowser(ctx: GraphContext, maxCharsOverride?: number): string {
  const maxChars = maxCharsOverride ?? MAX_BROWSER_CHARS;
  const matchedSet = new Set(ctx._matchedLabels ?? []);
  const lines: string[] = [];
  let charCount = 0;

  // Build adjacency for inline connections
  const adjOut = new Map<string, string[]>();
  const adjIn = new Map<string, string[]>();
  for (const l of ctx.links) {
    if (!adjOut.has(l.from)) adjOut.set(l.from, []);
    adjOut.get(l.from)!.push(`→${l.to}:${l.label}`);
    if (!adjIn.has(l.to)) adjIn.set(l.to, []);
    adjIn.get(l.to)!.push(`←${l.from}:${l.label}`);
  }

  // Header
  const header = `Dossier: ${ctx.dossier.name}\n${ctx.elements.length} entités, ${ctx.links.length} liens\n`;
  lines.push(header);
  charCount += header.length;

  // Split matched vs neighbor entities
  const matched = ctx.elements.filter((e) => matchedSet.has(e.label));
  const neighbors = ctx.elements.filter((e) => !matchedSet.has(e.label));

  // 1. Matched entities — full detail (always included)
  for (const e of matched) {
    const line = serializeBrowserEntity(e, adjOut, adjIn, 'full');
    lines.push(line);
    charCount += line.length + 1;
  }

  // 2. Neighbor entities — minimal detail, budget-aware
  for (const e of neighbors) {
    const line = serializeBrowserEntity(e, adjOut, adjIn, 'minimal');
    if (charCount + line.length + 1 > maxChars) break;
    lines.push(line);
    charCount += line.length + 1;
  }

  // Metrics: central nodes and bridges (compact, useful for context)
  if (ctx.metrics && charCount < maxChars) {
    if (ctx.metrics.centralNodes && ctx.metrics.centralNodes.length > 0) {
      lines.push('Central: ' + ctx.metrics.centralNodes.map((n) => n.label).join(', '));
    }
    if (ctx.metrics.bridges && ctx.metrics.bridges.length > 0) {
      lines.push('Ponts: ' + ctx.metrics.bridges.join(', '));
    }
  }

  return lines.join('\n');
}

function serializeBrowserEntity(
  e: SerializedElement,
  adjOut: Map<string, string[]>,
  adjIn: Map<string, string[]>,
  level: 'full' | 'minimal',
): string {
  const parts: string[] = [];

  // Label + tags (always)
  parts.push(`**${e.label}** [${e.tags.join(',')}]`);

  if (level === 'full') {
    // Date
    if (e.date) parts.push(e.date);

    // Properties
    const propEntries = Object.entries(e.properties);
    if (propEntries.length > 0) {
      parts.push(propEntries.map(([k, v]) => `${k}=${v}`).join(', '));
    }

    // Notes (200 chars for matched entities)
    if (e.notes) {
      parts.push(truncate(stripMd(e.notes), 200));
    }

    // Extracted text from attached files (200 chars — often contains the answer)
    if (e.extractedTexts.length > 0) {
      parts.push('Doc:' + truncate(stripMd(e.extractedTexts[0]), 200));
    }

    // Events
    if (e.events.length > 0) {
      const evts = e.events.map((ev) => `${ev.date}:${ev.label}`).join('; ');
      const s = e.eventsSummary;
      const suffix = s
        ? ` (${s.sampledCount}/${s.totalCount}${s.geoSpan ? `, ${s.geoSpan.spanKm}km` : ''})`
        : '';
      parts.push(`Evt${suffix}:${evts}`);
    }
  }

  // Connections (both levels — always useful for graph navigation)
  const outs = adjOut.get(e.label) ?? [];
  const ins = adjIn.get(e.label) ?? [];
  if (outs.length > 0 || ins.length > 0) {
    parts.push([...outs, ...ins].join(' '));
  }

  return parts.join(' | ');
}

export const MAX_READABLE_CHARS = 80_000; // ~20k tokens — leaves room for prompt + history


function serializeReadable(
  ctx: GraphContext,
  fullCtx?: GraphContext,
  maxCharsOverride?: number,
  profile: ContextProfile = 'dialogue',
  stats?: { omitted: number },
): string {
  const maxChars = maxCharsOverride ?? MAX_READABLE_CHARS;
  const isAnalysis = profile === 'analysis';
  const lines: string[] = [];
  let charCount = 0;
  // Use full context for the index if available (scoped mode)
  const indexElements = fullCtx ? fullCtx.elements : ctx.elements;
  const isScoped = fullCtx != null && fullCtx.elements.length !== ctx.elements.length;

  // ─── Dossier header
  lines.push(`# Dossier: ${ctx.dossier.name}`);
  if (ctx.dossier.description) {
    lines.push(truncate(stripMd(ctx.dossier.description), 200));
  }
  if (ctx.dossier.startDate) {
    lines.push(`Date début: ${ctx.dossier.startDate}`);
  }
  if (ctx.dossier.tags.length > 0) {
    lines.push(`Tags: ${ctx.dossier.tags.join(', ')}`);
  }
  lines.push('');

  // ─── Query filter applied on the canvas
  if (ctx.queryFocus) {
    lines.push(`## Filtre appliqué : seules les ${ctx.queryFocus.length} entités affichées dans ZeroNeurone sont fournies`);
    lines.push('');
  }

  // ─── Name index for fast entity lookup (dialogue only)
  // Reports and analysis read the detail sections sequentially — the
  // index is pure redundancy there (every label appears again below).
  if (profile === 'dialogue') {
    lines.push(`## Index des entités (${indexElements.length})`);
    for (const e of indexElements) {
      const tags = e.tags.length > 0 ? ` [${e.tags.join(', ')}]` : '';
      lines.push(`- ${e.label}${tags}`);
    }
    if (isScoped) {
      lines.push('');
      lines.push(`(Détail ci-dessous limité aux ${ctx.elements.length} entités pertinentes)`);
    }
    lines.push('');
  }

  // ─── Build link index per element label for inline display
  // Full detail on the source side only; the target side gets a short
  // back-reference — the full line was previously duplicated on both
  // sides, doubling the token cost of every link.
  const linksFrom = new Map<string, string[]>();
  const linksTo = new Map<string, string[]>();
  for (const l of ctx.links) {
    const desc = formatLinkLine(l);
    if (!linksFrom.has(l.from)) linksFrom.set(l.from, []);
    linksFrom.get(l.from)!.push(`→ ${l.to}: ${desc}`);
    if (!linksTo.has(l.to)) linksTo.set(l.to, []);
    linksTo.get(l.to)!.push(`← ${l.from}: ${l.label}`);
  }

  // ─── Partition homogeneous bulk entities → markdown tables
  // Entities sharing the same tags + property keys, with no events, notes
  // or documents (typical of forensic imports) are emitted as table rows
  // instead of detail blocks — property keys written once per group.
  const TABULAR_MIN_GROUP = 8;
  const tabularGroups = new Map<string, SerializedElement[]>();
  for (const e of ctx.elements) {
    if (e.events.length > 0 || e.extractedTexts.length > 0 || e.notes || e.dateRange) continue;
    const key = `${[...e.tags].sort().join(',')}::${Object.keys(e.properties).sort().join(',')}`;
    const group = tabularGroups.get(key);
    if (group) group.push(e);
    else tabularGroups.set(key, [e]);
  }
  const tabularLabels = new Set<string>();
  const tables: SerializedElement[][] = [];
  for (const members of tabularGroups.values()) {
    if (members.length < TABULAR_MIN_GROUP) continue;
    tables.push(members);
    for (const m of members) tabularLabels.add(m.label);
  }

  // ─── Détail des entités (budget-aware, triés par centralité)
  // When budget is exceeded we truncate — so put the most central
  // entities first to make sure they survive.
  const centralityRank = new Map<string, number>();
  const centralNodes = ctx.metrics?.centralNodes ?? [];
  for (let i = 0; i < centralNodes.length; i++) {
    centralityRank.set(centralNodes[i]!.label, centralNodes.length - i);
  }
  const orderedElements = [...ctx.elements]
    .filter((e) => !tabularLabels.has(e.label))
    .sort((a, b) => {
      const ra = centralityRank.get(a.label) ?? 0;
      const rb = centralityRank.get(b.label) ?? 0;
      return rb - ra;
    });

  lines.push(`## Détail des entités`);
  lines.push('');
  charCount = lines.join('\n').length;
  let truncatedCount = 0;
  for (const e of orderedElements) {
    if (charCount > maxChars) {
      truncatedCount++;
      continue;
    }
    const block: string[] = [];
    block.push(`### ${e.label} (id: ${e.id})`);
    if (e.tags.length > 0) block.push(`Type: ${e.tags.join(', ')}`);

    const propEntries = Object.entries(e.properties).filter(([, v]) => v != null && v !== '');
    if (propEntries.length > 0) {
      for (const [k, v] of propEntries) {
        block.push(`${k}: ${v}`);
      }
    }

    if (e.confidence != null) block.push(`Confiance: ${e.confidence}%`);
    if (e.source) block.push(`Source: ${e.source}`);
    if (e.date) block.push(`Date: ${e.date}`);
    if (e.dateRange) block.push(`Période: ${e.dateRange.start} → ${e.dateRange.end}`);
    if (e.notes) block.push(`Notes: ${truncate(stripMd(e.notes), isAnalysis ? 150 : 300)}`);

    if (e.events.length > 0) {
      const s = e.eventsSummary;
      const header = s
        ? `Événements (échantillon ${s.sampledCount}/${s.totalCount}` +
          (s.dateRange ? `, ${s.dateRange.start} → ${s.dateRange.end}` : '') +
          (s.geoSpan ? `, zone ${s.geoSpan.spanKm} km` : '') +
          `):`
        : 'Événements:';
      block.push(header);
      for (const ev of e.events) {
        const period = ev.dateEnd ? `${ev.date} → ${ev.dateEnd}` : ev.date;
        const desc = ev.description ? truncate(stripMd(ev.description), 150) : '';
        block.push(`  - [${period}] ${ev.label}${desc ? ': ' + desc : ''}`);
      }
    }

    if (e.extractedTexts.length > 0 && !isAnalysis) {
      const omitted = e.extractedTextsOmitted ?? 0;
      block.push(omitted > 0
        ? `Documents attachés (${e.extractedTexts.length} affichés, +${omitted} non listés):`
        : 'Documents attachés:');
      for (const t of e.extractedTexts) {
        block.push(`  "${truncate(t, 200)}"`);
      }
    }

    // Inline connections
    const outLinks = linksFrom.get(e.label) ?? [];
    const inLinks = linksTo.get(e.label) ?? [];
    if (outLinks.length > 0 || inLinks.length > 0) {
      block.push('Connexions:');
      for (const l of outLinks) block.push(`  ${l}`);
      for (const l of inLinks) block.push(`  ${l}`);
    }

    block.push('');
    const blockText = block.join('\n');
    charCount += blockText.length;
    lines.push(blockText);
  }
  if (truncatedCount > 0) {
    lines.push(`(${truncatedCount} entités supplémentaires omises — budget contexte dépassé)\n`);
  }
  if (stats) stats.omitted = truncatedCount;

  // ─── Homogeneous groups as tables (budget-aware)
  if (tables.length > 0) {
    const esc = (v: unknown) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push('## Groupes d\'entités homogènes');
    lines.push('(entités de même type et mêmes propriétés, une ligne chacune)');
    lines.push('');
    charCount += 90;
    let omittedRows = 0;
    for (const members of tables) {
      const propKeys = Object.keys(members[0]!.properties).sort();
      const hasDate = members.some((m) => m.date);
      const hasConf = members.some((m) => m.confidence != null);
      const hasSource = members.some((m) => m.source);
      const tags = members[0]!.tags;

      const header = `### [${tags.join(', ') || 'sans type'}] — ${members.length} entités`;
      const cols = ['Entité', ...propKeys];
      if (hasDate) cols.push('Date');
      if (hasConf) cols.push('Confiance');
      if (hasSource) cols.push('Source');
      cols.push('Connexions');

      const head = `| ${cols.join(' | ')} |`;
      const sep = `|${cols.map(() => '---').join('|')}|`;
      lines.push(header, head, sep);
      charCount += header.length + head.length + sep.length + 3;

      for (const m of members) {
        if (charCount > maxChars) {
          omittedRows++;
          continue;
        }
        const conns = [...(linksFrom.get(m.label) ?? []), ...(linksTo.get(m.label) ?? [])].join('; ');
        const cells = [esc(m.label), ...propKeys.map((k) => esc(m.properties[k]))];
        if (hasDate) cells.push(esc(m.date ?? ''));
        if (hasConf) cells.push(m.confidence != null ? `${m.confidence}%` : '');
        if (hasSource) cells.push(esc(m.source));
        cells.push(esc(truncate(conns, 120)));
        const row = `| ${cells.join(' | ')} |`;
        lines.push(row);
        charCount += row.length + 1;
      }
      lines.push('');
    }
    if (omittedRows > 0) {
      lines.push(`(${omittedRows} lignes omises — budget contexte dépassé)\n`);
    }
    if (stats) stats.omitted += omittedRows;
  }

  // Links already shown inline per entity — no separate section needed

  // ─── Comments
  if (ctx.comments && ctx.comments.length > 0) {
    lines.push(`## Commentaires analystes`);
    for (const c of ctx.comments) {
      const status = c.resolved ? '[résolu]' : '[ouvert]';
      lines.push(`- ${c.target} ${status} (${c.author}): ${truncate(c.content, 200)}`);
    }
    lines.push('');
  }

  // ─── Metrics
  if (ctx.metrics) {
    lines.push('## Métriques du graphe');
    if (ctx.metrics.centralNodes && ctx.metrics.centralNodes.length > 0) {
      lines.push('Nœuds centraux: ' + ctx.metrics.centralNodes.map((n) => `${n.label} (${n.score})`).join(', '));
    }
    if (ctx.metrics.bridges && ctx.metrics.bridges.length > 0) {
      lines.push('Ponts (intermédiaires clés): ' + ctx.metrics.bridges.join(', '));
    }
    if (ctx.metrics.clusters && ctx.metrics.clusters.length > 0) {
      lines.push('Clusters:');
      for (const c of ctx.metrics.clusters) {
        lines.push(`  - Groupe ${c.id} (${c.size} membres): ${c.memberLabels.join(', ')}`);
      }
    }
    if (ctx.metrics.isolated && ctx.metrics.isolated.length > 0) {
      lines.push('Isolés (sans connexion): ' + ctx.metrics.isolated.join(', '));
    }
    lines.push('');
  }

  // Timeline omitted in text mode — events are already inline per entity

  return lines.join('\n');
}

function formatLinkLine(l: SerializedLink): string {
  const parts = [l.label];
  const propEntries = Object.entries(l.properties);
  if (propEntries.length > 0) {
    parts.push(`(${propEntries.map(([k, v]) => `${k}=${v}`).join(', ')})`);
  }
  if (l.confidence != null) parts.push(`[confiance: ${l.confidence}%]`);
  if (l.source) parts.push(`[source: ${l.source}]`);
  if (l.date) parts.push(`[${l.date}]`);
  if (l.notes) parts.push(`— ${truncate(stripMd(l.notes), 200)}`);
  return parts.join(' ');
}
