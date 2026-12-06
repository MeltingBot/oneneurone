// ─── Tool session ───────────────────────────────────────────
//
// What lives for one conversation: short ids shown to the model (e14, l3,
// v7, s2; d4 and k9 for rows of the DataLake) and the named sets it built.
// The model never sees a UUID.

import type { GraphIndex } from './graphIndex.ts';
import { normalizeText } from './text.ts';

/** e element, l link, v event of the graph; d element row, k link row of the DataLake */
export type RefKind = 'e' | 'l' | 'v' | 'd' | 'k';

export interface NamedSet {
  id: string;
  ids: Set<string>;
  /** How the set was built, for the conversation state and the log */
  definition: string;
  /** Cited in an answer: kept when the cap is reached */
  cited: boolean;
  lastUsed: number;
}

/**
 * Label shown to the model and its reverse, for pseudonymization with a
 * remote endpoint. Identity by default.
 */
export interface LabelCodec {
  encode(elementId: string, label: string): string;
  /** Real text for a pseudonym the model wrote, or null if it is not one */
  decode(text: string): string | null;
}

const IDENTITY: LabelCodec = { encode: (_id, label) => label, decode: () => null };

export const MAX_SETS = 30;

export class ToolSession {
  private readonly toShort = new Map<string, string>();
  private readonly toUuid = new Map<string, string>();
  private readonly counters: Record<RefKind | 's', number> = { e: 0, l: 0, v: 0, d: 0, k: 0, s: 0 };
  /** Labels of the DataLake rows handed out (the graph index does not hold them) */
  private readonly lakeLabels = new Map<string, string>();
  /** Last ZNQuery on elements each DataLake answered in the current answer (by DataLake id) */
  private readonly lakeQueries = new Map<string, { text: string; total: number }>();
  private readonly sets = new Map<string, NamedSet>();
  private clock = 0;

  index: GraphIndex;
  codec: LabelCodec;

  constructor(index: GraphIndex, codec: LabelCodec = IDENTITY) {
    this.index = index;
    this.codec = codec;
  }

  /**
   * The dossier changed between two questions: work on the new index, keep
   * the short ids and sets of the conversation (ids of removed elements are
   * skipped by the tools).
   */
  rebind(index: GraphIndex, codec: LabelCodec = this.codec): void {
    this.index = index;
    this.codec = codec;
  }

  /** Short id for an element, link or event, created on first use */
  short(kind: RefKind, uuid: string): string {
    const key = kind + ':' + uuid;
    let s = this.toShort.get(key);
    if (!s) {
      s = kind + ++this.counters[kind];
      this.toShort.set(key, s);
      this.toUuid.set(s, uuid);
    }
    return s;
  }

  /** UUID behind a short id, or null */
  uuid(shortId: string): string | null {
    return this.toUuid.get(shortId.trim().toLowerCase()) ?? null;
  }

  /** Short ids handed out so far, for the log and reference checks */
  issued(): ReadonlyMap<string, string> {
    return this.toUuid;
  }

  label(elementId: string): string {
    const e = this.index.elements.get(elementId);
    return e ? this.codec.encode(elementId, e.label) : '';
  }

  /** Short id of a DataLake element row, its label kept for the conversation state */
  lakeShort(rowId: string, label: string): string {
    if (label) this.lakeLabels.set(rowId, label);
    return this.short('d', rowId);
  }

  /** A ZNQuery on elements a DataLake answered: offered to the analyst as a selection in that DataLake */
  noteLakeQuery(lakeId: string, text: string, total: number): void {
    this.lakeQueries.set(lakeId, { text, total });
  }

  /** The queries noted since the last call, by DataLake id; forgotten afterwards (one answer's) */
  takeLakeQueries(): Map<string, { text: string; total: number }> {
    const out = new Map(this.lakeQueries);
    this.lakeQueries.clear();
    return out;
  }

  /** Label of a DataLake element row handed out, as read (not pseudonymized: the DataLake goes as is) */
  lakeLabel(rowId: string): string {
    return this.lakeLabels.get(rowId) ?? '';
  }

  /** Label of what a short id names: a graph element (as sent) or a DataLake row; '' otherwise */
  refLabel(ref: string): string {
    const uuid = this.uuid(ref);
    if (!uuid) return '';
    const kind = ref.trim().toLowerCase()[0];
    return kind === 'e' ? this.label(uuid) : kind === 'd' ? this.lakeLabel(uuid) : '';
  }

  // ─── Sets ────────────────────────────────────────────────

  addSet(ids: Set<string>, definition: string): NamedSet {
    const id = 's' + ++this.counters.s;
    const set: NamedSet = { id, ids, definition, cited: false, lastUsed: ++this.clock };
    this.sets.set(id, set);
    this.evict();
    return set;
  }

  getSet(id: string): NamedSet | null {
    const set = this.sets.get(id.trim().toLowerCase()) ?? null;
    if (set) set.lastUsed = ++this.clock;
    return set;
  }

  markCited(id: string): void {
    const set = this.sets.get(id);
    if (set) set.cited = true;
  }

  activeSets(): NamedSet[] {
    return [...this.sets.values()];
  }

  /** Over the cap: drop the least recently used sets not cited in an answer */
  private evict(): void {
    if (this.sets.size <= MAX_SETS) return;
    const candidates = [...this.sets.values()].filter((s) => !s.cited).sort((a, b) => a.lastUsed - b.lastUsed);
    for (const s of candidates) {
      if (this.sets.size <= MAX_SETS) break;
      this.sets.delete(s.id);
    }
  }

  // ─── Element references ──────────────────────────────────

  /**
   * Element designated by the model: a short id (e14), or a label that
   * matches exactly one element (pseudonyms decoded first).
   */
  resolveElement(ref: string): { id: string } | { error: 'not_found' | 'ambiguous'; candidates: string[] } {
    const text = String(ref ?? '').trim();
    if (/^e\d+$/i.test(text)) {
      const id = this.uuid(text);
      return id && this.index.elements.has(id) ? { id } : { error: 'not_found', candidates: [] };
    }
    const real = this.codec.decode(text) ?? text;
    const exact = this.index.byExactLabel(real);
    if (exact.length === 1) return { id: exact[0]! };
    if (exact.length > 1) return { error: 'ambiguous', candidates: exact };
    const byId = this.index.byIdentifier(real);
    if (byId.length === 1) return { id: byId[0]! };
    if (byId.length > 1) return { error: 'ambiguous', candidates: byId };
    return { error: 'not_found', candidates: [] };
  }

  /** Decode a free-text query (pseudonyms → real text) before searching */
  decodeQuery(text: string): string {
    const whole = this.codec.decode(text.trim());
    if (whole) return whole;
    return text;
  }

  /** Normalized form used to compare link labels */
  static linkLabelKey(label: string): string {
    return normalizeText(label);
  }
}
