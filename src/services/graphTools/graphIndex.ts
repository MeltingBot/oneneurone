// ─── Graph index ────────────────────────────────────────────
//
// In-memory index of a dossier for the graph tools: adjacency, types,
// dated events, search keys. Built from plain ZN data (elements, links),
// with no store or DOM access, so it can run in a Worker.

import { formatPropertyValue } from '../../utils/dateFormat.ts';
import { normalizeText, normalizeIdentifier } from './text.ts';

// ─── Input shapes (subset of ZN's Element / Link) ──────────

export interface RawProperty { key: string; value: unknown; type?: string; timeZone?: string }
export interface RawGeo { type?: string; lat?: number; lng?: number; center?: { lat: number; lng: number } }
export interface RawEvent {
  id: string;
  geo?: RawGeo | null;
  date: Date | string;
  dateEnd?: Date | string | null;
  label: string;
  description?: string;
  source?: string;
}
export interface RawElement {
  id: string;
  label: string;
  tags?: string[];
  properties?: RawProperty[];
  notes?: string;
  source?: string;
  date?: Date | string | null;
  dateRange?: { start: Date | string | null; end: Date | string | null } | null;
  events?: RawEvent[];
  assetIds?: string[];
  geo?: RawGeo | null;
}
export interface RawLink {
  id: string;
  fromId: string;
  toId: string;
  label?: string;
  tags?: string[];
  properties?: RawProperty[];
  notes?: string;
  source?: string;
  date?: Date | string | null;
  dateRange?: { start: Date | string | null; end: Date | string | null } | null;
  direction?: 'none' | 'forward' | 'backward' | 'both';
}

export interface GraphIndexInput {
  elements: RawElement[];
  links: RawLink[];
  /** TagSet names: an element's type is its first tag that names a TagSet */
  typeNames?: string[];
  /** Salient properties per type (TagSet suggested properties) */
  salientProperties?: Record<string, string[]>;
  /** Generic hubs, left out of path searches by default */
  hubIds?: Iterable<string>;
  /** Betweenness per element, when the host computed it */
  betweenness?: Map<string, number>;
}

// ─── Indexed shapes ────────────────────────────────────────

export interface IndexedElement {
  id: string;
  label: string;
  type: string | null;
  tags: string[];
  props: [string, string][];
  notes: string;
  /** Distinct sources: source field, events' sources, attached documents */
  sourceCount: number;
  /** Element's own date or date range start, for periods */
  date: number | null;
  dateEnd: number | null;
  eventIds: string[];
  /** Point, or centre of a zone */
  geo: LatLng | null;
}

export interface LatLng { lat: number; lng: number }

export interface IndexedLink {
  id: string;
  from: string;
  to: string;
  label: string;
  tags: string[];
  props: [string, string][];
  date: number | null;
  dateEnd: number | null;
  direction: 'none' | 'forward' | 'backward' | 'both';
}

export interface IndexedEvent {
  id: string;
  elementId: string;
  date: number;
  dateEnd: number | null;
  label: string;
  description: string;
  geo: LatLng | null;
}

export interface Neighbor { linkId: string; other: string }

const NO_TYPE = null;

/** Words of questions that name nothing, even when a label happens to contain them */
const COMMON_WORDS = new Set([
  'dossier', 'graphe', 'graph', 'element', 'elements', 'lien', 'liens', 'quoi', 'quel', 'quelle', 'quels', 'quelles',
  'tous', 'toutes', 'avec', 'dans', 'pour', 'plus', 'sont', 'entre', 'faire', 'peux', 'peut', 'dire', 'regarder',
  'resume', 'resumer', 'explique', 'expliquer', 'affaire', 'personne', 'personnes', 'combien', 'comment', 'pourquoi',
  'what', 'which', 'with', 'about', 'tell', 'more', 'show', 'there',
]);

function toTime(d: Date | string | null | undefined): number | null {
  if (d == null || d === '') return null;
  const t = d instanceof Date ? d.getTime() : Date.parse(d);
  return Number.isFinite(t) ? t : null;
}

function toLatLng(g: RawGeo | null | undefined): LatLng | null {
  if (!g) return null;
  const p = g.type === 'polygon' || (g.lat == null && g.center) ? g.center : g;
  if (!p || typeof p.lat !== 'number' || typeof p.lng !== 'number') return null;
  return Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { lat: p.lat, lng: p.lng } : null;
}

/** A property value as ZN shows it: dates on their local day, datetimes in their time zone */
function propValue(p: RawProperty): string | null {
  if (p.value == null || p.value === '') return null;
  const v = formatPropertyValue(p);
  return v == null ? null : String(v);
}

function propPairs(props: RawProperty[] | undefined): [string, string][] {
  const out: [string, string][] = [];
  for (const p of props ?? []) {
    const v = propValue(p);
    if (p.key && v != null) out.push([p.key, v]);
  }
  return out;
}

export class GraphIndex {
  readonly elements = new Map<string, IndexedElement>();
  readonly links = new Map<string, IndexedLink>();
  readonly events = new Map<string, IndexedEvent>();
  /** Events sorted by date */
  readonly eventsByDate: IndexedEvent[] = [];
  readonly adjacency = new Map<string, Neighbor[]>();
  readonly hubs: Set<string>;
  readonly betweenness: Map<string, number> | null;
  /** Normalized label → element ids */
  private readonly labelKeys = new Map<string, string[]>();
  /** Word of a label (4 letters or more) → element ids */
  private readonly labelWords = new Map<string, string[]>();
  /** Normalized identifier (phone, email, IBAN…) → element ids */
  private readonly identifierKeys = new Map<string, string[]>();
  private readonly salient = new Map<string, string[]>();
  /** Normalized property name → [name as written, element ids carrying it] */
  private readonly propertyKeys = new Map<string, { name: string; ids: string[] }>();

  constructor(input: GraphIndexInput) {
    const typeNames = new Set(input.typeNames ?? []);
    this.hubs = new Set(input.hubIds ?? []);
    this.betweenness = input.betweenness ?? null;

    for (const e of input.elements) {
      const tags = e.tags ?? [];
      const type = tags.find((t) => typeNames.has(t)) ?? tags[0] ?? NO_TYPE;
      const sources = new Set<string>();
      if (e.source?.trim()) sources.add(e.source.trim());
      const eventIds: string[] = [];
      for (const ev of e.events ?? []) {
        const date = toTime(ev.date);
        if (date == null) continue;
        const indexed: IndexedEvent = {
          id: ev.id,
          elementId: e.id,
          date,
          dateEnd: toTime(ev.dateEnd ?? null),
          label: ev.label ?? '',
          description: ev.description ?? '',
          geo: toLatLng(ev.geo),
        };
        this.events.set(ev.id, indexed);
        this.eventsByDate.push(indexed);
        eventIds.push(ev.id);
        if (ev.source?.trim()) sources.add(ev.source.trim());
      }
      const props = propPairs(e.properties);
      this.elements.set(e.id, {
        id: e.id,
        label: e.label ?? '',
        type,
        tags,
        props,
        notes: e.notes ?? '',
        sourceCount: sources.size + (e.assetIds?.length ?? 0),
        date: toTime(e.date ?? e.dateRange?.start ?? null),
        dateEnd: toTime(e.dateRange?.end ?? null),
        eventIds,
        geo: toLatLng(e.geo),
      });
      this.adjacency.set(e.id, []);
      this.addKey(this.labelKeys, normalizeText(e.label ?? ''), e.id);
      for (const w of normalizeText(e.label ?? '').split(' ')) if (w.length >= 4) this.addKey(this.labelWords, w, e.id);
      for (const [k, v] of props) {
        const id = normalizeIdentifier(v);
        if (id) this.addKey(this.identifierKeys, id, e.id);
        const nk = normalizeText(k);
        if (nk) {
          const entry = this.propertyKeys.get(nk) ?? { name: k, ids: [] };
          if (entry.ids[entry.ids.length - 1] !== e.id) entry.ids.push(e.id);
          this.propertyKeys.set(nk, entry);
        }
      }
    }
    this.eventsByDate.sort((a, b) => a.date - b.date);

    for (const l of input.links) {
      if (!this.elements.has(l.fromId) || !this.elements.has(l.toId)) continue;
      this.links.set(l.id, {
        id: l.id,
        from: l.fromId,
        to: l.toId,
        label: l.label ?? '',
        tags: l.tags ?? [],
        props: propPairs(l.properties),
        date: toTime(l.date ?? l.dateRange?.start ?? null),
        dateEnd: toTime(l.dateRange?.end ?? null),
        direction: l.direction ?? 'none',
      });
      this.adjacency.get(l.fromId)!.push({ linkId: l.id, other: l.toId });
      if (l.toId !== l.fromId) this.adjacency.get(l.toId)!.push({ linkId: l.id, other: l.fromId });
    }

    this.computeSalient(input.salientProperties ?? {});
  }

  private addKey(map: Map<string, string[]>, key: string, id: string): void {
    if (!key) return;
    const list = map.get(key);
    if (list) { if (!list.includes(id)) list.push(id); } else map.set(key, [id]);
  }

  /** Declared salient properties, else the five most filled for the type */
  private computeSalient(declared: Record<string, string[]>): void {
    const counts = new Map<string, Map<string, number>>();
    for (const e of this.elements.values()) {
      const t = e.type ?? '';
      let c = counts.get(t);
      if (!c) { c = new Map(); counts.set(t, c); }
      for (const [k] of e.props) c.set(k, (c.get(k) ?? 0) + 1);
    }
    for (const [t, c] of counts) {
      const own = declared[t]?.filter((k) => c.has(k));
      if (own && own.length > 0) { this.salient.set(t, own); continue; }
      this.salient.set(t, [...c.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([k]) => k));
    }
  }

  salientProperties(type: string | null): string[] {
    return this.salient.get(type ?? '') ?? [];
  }

  degree(id: string): number {
    return this.adjacency.get(id)?.length ?? 0;
  }

  neighbors(id: string): Neighbor[] {
    return this.adjacency.get(id) ?? [];
  }

  /** Elements whose label normalizes exactly to `text` */
  byExactLabel(text: string): string[] {
    return this.labelKeys.get(normalizeText(text)) ?? [];
  }

  /** Elements carrying this identifier in a property */
  byIdentifier(text: string): string[] {
    const key = normalizeIdentifier(text);
    return key ? this.identifierKeys.get(key) ?? [] : [];
  }

  /**
   * Elements whose full label is written in the text (normalized, whole
   * words, labels of 4 characters or more). Longest labels first.
   */
  labelsIn(text: string, limit = 5): string[] {
    const t = ` ${normalizeText(text)} `;
    const hits: [string, string[]][] = [];
    for (const [label, ids] of this.labelKeys) {
      if (label.length >= 4 && t.includes(` ${label} `)) hits.push([label, ids]);
    }
    hits.sort((a, b) => b[0].length - a[0].length);
    return hits.slice(0, limit).flatMap(([, ids]) => ids).slice(0, limit);
  }

  /**
   * Elements named in the text by a full label, or by a word that only a few
   * labels carry ("Verdier" for "Laurent Verdier"). Common words are skipped.
   */
  elementsNamedIn(text: string, maxPerWord = 3): string[] {
    const found = new Set(this.labelsIn(text));
    for (const w of new Set(normalizeText(text).split(' '))) {
      if (w.length < 4 || COMMON_WORDS.has(w)) continue;
      const ids = this.labelWords.get(w);
      if (ids && ids.length <= maxPerWord) for (const id of ids) found.add(id);
    }
    return [...found];
  }

  /** Elements carrying a property of this name (accents and case ignored), or null */
  byPropertyName(text: string): { name: string; ids: string[] } | null {
    return this.propertyKeys.get(normalizeText(text)) ?? null;
  }

  /** Normalized label keys, for fuzzy search */
  labelEntries(): IterableIterator<[string, string[]]> {
    return this.labelKeys.entries();
  }
}
