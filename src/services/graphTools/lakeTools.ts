// ─── DataLake tools ─────────────────────────────────────────
//
// Tools the model calls to read the dossier's DataLake (ZN `api.datalake`,
// contract 6): rows too many for the graph, read by search, card, contacts,
// links between two rows, activity over time and ZNQuery. Asynchronous,
// unlike the graph tools; same shape of results (short ids, compact JSON).
// Rows get short ids `d` (element) and `k` (link); a graph element copied
// from a row stands for that row.

import type { ToolSession } from './session.ts';
import type { Args, JsonSchema, ToolResult } from './tools.ts';
import { ToolError, compact, parseBound, validateAgainst } from './tools.ts';
import { normalizeText, truncateText } from './text.ts';

// ─── What OneNeurone reads of ZN's DataLake API ────────────

export type LakePeriod = [number, number];

export interface LakeElementRow {
  id: string;
  label: string;
  kind?: string;
  geo?: { lat: number; lng: number };
  t?: number;
  source?: string;
  notes?: string;
  properties?: Record<string, unknown>;
  of?: string;
}

export interface LakeLinkRow {
  id: string;
  fromId: string;
  toId: string;
  at?: number;
  type?: string;
  label?: string;
  geo?: { lat: number; lng: number };
  source?: string;
  notes?: string;
  properties?: Record<string, unknown>;
}

interface LakeContactSide { count: number; first: number | null; last: number | null }
interface LakeContact extends LakeContactSide { id: string; label: string; kind?: string; out: LakeContactSide; in: LakeContactSide }

export type LakeQueryResult =
  | { status: 'done'; kind: 'elements'; rows: LakeElementRow[]; total: number; next: string | null }
  | { status: 'done'; kind: 'links'; rows: LakeLinkRow[]; total: number; partial: boolean; next: string | null }
  | { status: 'invalid'; message: string; position?: number }
  | { status: 'refused'; refused: Array<{ field: string; reason: string }>; reached?: { what: string; reached: number; max: number; unit: string }; linksOver?: true }
  | { status: 'needsIndex'; missing: Array<{ kind: string; path: string }> }
  | { status: 'scanOnly'; fields: Array<{ field: string; reason: string }> }
  | { status: 'noIndex' };

/** Subset of ZN's `DataLakeAPI` (plugin-api.d.ts) the tools use */
export interface LakeAPI {
  version: number;
  originProperty: string;
  available(dossierId: string): Promise<'ready' | 'empty' | 'not-moved' | 'unsupported'>;
  count(dossierId: string, sel?: { scope?: string; kind?: string }): Promise<{ elements: number; links: number }>;
  linksBetween(dossierId: string, a: string, b: string, o: { period?: LakePeriod; limit: number; types?: string[] }):
    Promise<{ links: LakeLinkRow[]; truncated: boolean }>;
  histogram(dossierId: string, id: string, buckets: number, period?: LakePeriod): Promise<{ counts: number[]; span: LakePeriod } | null>;
  search(dossierId: string, text: string, o?: { limit?: number; in?: 'elements' | 'links' }):
    Promise<{ hits: Array<LakeElementRow | LakeLinkRow>; next: string | null }>;
  get?(dossierId: string, ids: string[], o?: { in?: 'elements' | 'links' }): Promise<Array<LakeElementRow | LakeLinkRow | null>>;
  contacts?(dossierId: string, id: string, o: { limit: number; period?: LakePeriod }): Promise<{ contacts: LakeContact[]; total: number }>;
  query?(dossierId: string, text: string, o?: { limit?: number }): Promise<LakeQueryResult>;
}

/** Contract of `api.datalake` the tools need (get, contacts, query) */
export const LAKE_CONTRACT = 6;

/** The dossier's DataLake, ready to be read by the tools */
export interface LakeAccess {
  api: LakeAPI;
  dossierId: string;
}

// ─── Definitions ───────────────────────────────────────────

export const LAKE_TOOL_NAMES = ['lake_search', 'lake_get', 'lake_contacts', 'lake_links', 'lake_activity', 'lake_query'] as const;
export type LakeToolName = typeof LAKE_TOOL_NAMES[number];

export function isLakeTool(name: string): name is LakeToolName {
  return (LAKE_TOOL_NAMES as readonly string[]).includes(name);
}

const S = { type: 'string' as const };
const int = (minimum: number, maximum: number) => ({ type: 'integer' as const, minimum, maximum });

export const LAKE_TOOL_SCHEMAS: Record<LakeToolName, JsonSchema> = {
  lake_search: {
    type: 'object',
    properties: { query: S, in: { type: 'string', enum: ['elements', 'links'] }, limit: int(1, 20) },
    required: ['query'], additionalProperties: false,
  },
  lake_get: { type: 'object', properties: { id: S }, required: ['id'], additionalProperties: false },
  lake_contacts: { type: 'object', properties: { id: S, from: S, to: S, limit: int(1, 30) }, required: ['id'], additionalProperties: false },
  lake_links: {
    type: 'object',
    properties: { a: S, b: S, from: S, to: S, type: S, limit: int(1, 50) },
    required: ['a', 'b'], additionalProperties: false,
  },
  lake_activity: { type: 'object', properties: { id: S, from: S, to: S, buckets: int(2, 24) }, required: ['id'], additionalProperties: false },
  lake_query: { type: 'object', properties: { query: S, limit: int(1, 50) }, required: ['query'], additionalProperties: false },
};

export interface LakeToolDefinition {
  name: LakeToolName;
  description: string;
  parameters: JsonSchema;
}

/** Definitions of the given DataLake tools, in the fixed order of LAKE_TOOL_NAMES */
export function lakeToolDefinitions(names: Iterable<string>, descriptions: Partial<Record<string, string>>): LakeToolDefinition[] {
  const wanted = new Set(names);
  return LAKE_TOOL_NAMES.filter((n) => wanted.has(n)).map((name) => ({
    name, description: descriptions[name] ?? '', parameters: LAKE_TOOL_SCHEMAS[name],
  }));
}

// ─── Execution ─────────────────────────────────────────────

export interface LakeContext {
  session: ToolSession;
  lake: LakeAccess;
  /** Pseudonyms the model wrote back to real text, before reading the DataLake */
  decode?: (text: string) => string;
}

const NOTES_MAX = 300;
const PROP_MAX = 200;
const MAX_PROPS = 25;
const FAR = 8.64e15;
/** Property of a graph element copied from a referential (not the dossier's DataLake): ZN's REFERENTIAL_ID_PROPERTY */
const REFERENTIAL_PROPERTY = 'DataLakeRef';

/** The dossier's DataLake row a graph element was copied from, as ZN's originOf: none for a referential's copy */
function originOf(props: [string, string][], key: string): string | null {
  if (props.some(([k, v]) => k === REFERENTIAL_PROPERTY && v)) return null;
  return props.find(([k]) => k === key)?.[1] || null;
}

/** Run one DataLake tool call. Never throws: errors come back as `{ error, message, … }`. */
export async function runLakeTool(name: string, args: unknown, ctx: LakeContext): Promise<ToolResult> {
  try {
    if (!isLakeTool(name)) throw new ToolError('unknown_tool', `Outil inconnu « ${name} ».`);
    const ignored: string[] = [];
    const a = validateAgainst(LAKE_TOOL_SCHEMAS[name], args, ignored);
    const out = await IMPL[name](a, ctx);
    return ignored.length > 0 && !('error' in out) ? { ...out, ignored } : out;
  } catch (err) {
    if (err instanceof ToolError) return { error: err.code, message: err.message, ...err.extra };
    return { error: 'datalake_failed', message: `Lecture du DataLake impossible : ${err instanceof Error ? err.message : String(err)}` };
  }
}

// ─── Helpers ───────────────────────────────────────────────

/** Date and time, local, to the minute (a DataLake holds calls and messages) */
function fmtTime(t: number | null | undefined): string | undefined {
  if (t == null || !Number.isFinite(t)) return undefined;
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return d.getHours() === 0 && d.getMinutes() === 0 ? day : `${day} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function periodOf(a: Args): LakePeriod | undefined {
  const from = parseBound(a.from as string | undefined, false, 'from');
  const to = parseBound(a.to as string | undefined, true, 'to');
  if (from == null && to == null) return undefined;
  return [from ?? -FAR, to ?? FAR];
}

function valueText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
}

function need<K extends 'get' | 'contacts' | 'query'>(ctx: LakeContext, member: K): NonNullable<LakeAPI[K]> {
  const fn = ctx.lake.api[member];
  if (typeof fn !== 'function') throw new ToolError('datalake_unavailable', 'Cette version de ZeroNeurone ne permet pas cette lecture du DataLake.');
  return fn.bind(ctx.lake.api) as NonNullable<LakeAPI[K]>;
}

const decoded = (ctx: LakeContext, text: string) => ctx.decode ? ctx.decode(text) : text;

/** Graph elements copied from a DataLake row, by row id (cached per index) */
const originCache = new WeakMap<object, { key: string; map: Map<string, string> }>();
function graphCopies(ctx: LakeContext): Map<string, string> {
  const index = ctx.session.index;
  const key = ctx.lake.api.originProperty;
  const hit = originCache.get(index);
  if (hit && hit.key === key) return hit.map;
  const map = new Map<string, string>();
  for (const e of index.elements.values()) {
    const v = originOf(e.props, key);
    if (v && !map.has(v)) map.set(v, e.id);
  }
  originCache.set(index, { key, map });
  return map;
}

/** The graph element copied from a row: its short id */
function inGraph(ctx: LakeContext, rowId: string): string | undefined {
  const id = graphCopies(ctx).get(rowId);
  return id ? ctx.session.short('e', id) : undefined;
}

function rowRef(ctx: LakeContext, id: string, label: string) {
  return compact({ id: ctx.session.lakeShort(id, label), label: label || undefined });
}

function elementRow(ctx: LakeContext, row: LakeElementRow, full = false): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: ctx.session.lakeShort(row.id, row.label),
    label: row.label,
    kind: row.kind,
    date: fmtTime(row.t),
    in_graph: inGraph(ctx, row.id),
  };
  if (full) {
    if (row.geo) out.geo = { lat: row.geo.lat, lng: row.geo.lng };
    if (row.of) out.position_of = ctx.session.lakeShort(row.of, '');
    out.source = row.source ? truncateText(row.source, PROP_MAX) : undefined;
    out.notes = row.notes ? truncateText(row.notes, NOTES_MAX) : undefined;
    const props = Object.entries(row.properties ?? {}).filter(([, v]) => v != null && v !== '');
    if (props.length > 0) {
      out.properties = Object.fromEntries(props.slice(0, MAX_PROPS).map(([k, v]) => [k, truncateText(valueText(v), PROP_MAX)]));
      if (props.length > MAX_PROPS) out.other_properties = props.slice(MAX_PROPS).map(([k]) => k);
    }
  }
  return compact(out);
}

/** Labels of rows named by links (their ends), read at once */
async function labelsOf(ctx: LakeContext, ids: Iterable<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const known = ctx.session.lakeLabel(id);
    if (known) out.set(id, known);
    else missing.push(id);
  }
  const get = ctx.lake.api.get;
  if (missing.length > 0 && typeof get === 'function') {
    const rows = await get.call(ctx.lake.api, ctx.lake.dossierId, missing);
    for (const r of rows) if (r && 'label' in r && typeof r.label === 'string') out.set(r.id, r.label);
  }
  return out;
}

function linkRow(ctx: LakeContext, row: LakeLinkRow, labels: Map<string, string>, full = false): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: ctx.session.short('k', row.id),
    from: rowRef(ctx, row.fromId, labels.get(row.fromId) ?? ''),
    to: rowRef(ctx, row.toId, labels.get(row.toId) ?? ''),
    at: fmtTime(row.at),
    type: row.type,
    label: row.label && row.label !== row.type ? row.label : undefined,
  };
  if (full) {
    if (row.geo) out.geo = { lat: row.geo.lat, lng: row.geo.lng };
    out.source = row.source ? truncateText(row.source, PROP_MAX) : undefined;
    out.notes = row.notes ? truncateText(row.notes, NOTES_MAX) : undefined;
    const props = Object.entries(row.properties ?? {}).filter(([, v]) => v != null && v !== '');
    if (props.length > 0) out.properties = Object.fromEntries(props.slice(0, MAX_PROPS).map(([k, v]) => [k, truncateText(valueText(v), PROP_MAX)]));
  }
  return compact(out);
}

const isLinkRow = (r: LakeElementRow | LakeLinkRow): r is LakeLinkRow => 'fromId' in r && 'toId' in r;

/**
 * Element row designated by the model: a short id (d4), a graph element
 * copied from a row (e12 or its label), a row id, or a label the DataLake
 * finds once.
 */
async function resolveRow(ctx: LakeContext, ref: string, param: string): Promise<{ id: string; label: string }> {
  const text = String(ref ?? '').trim();
  if (/^s\d+$/i.test(text)) {
    throw new ToolError('set_not_element', `« ${ref} » est un ensemble du graphe, ce paramètre attend une ligne du DataLake.`, { param });
  }
  if (/^k\d+$/i.test(text)) {
    throw new ToolError('link_not_element', `« ${ref} » est un lien du DataLake, ce paramètre attend un élément.`, { param, hint: 'lake_get sur ce lien donne ses deux bouts' });
  }
  if (/^d\d+$/i.test(text)) {
    const id = ctx.session.uuid(text);
    if (!id) throw new ToolError('not_found', `Aucune ligne « ${ref} » dans cette conversation.`, { param, hint: 'utilisez lake_search' });
    return { id, label: ctx.session.lakeLabel(id) || (await labelsOf(ctx, [id])).get(id) || '' };
  }
  // A graph element: the row it was copied from
  const fromGraph = (elementId: string) => {
    const e = ctx.session.index.elements.get(elementId);
    return e ? originOf(e.props, ctx.lake.api.originProperty) : null;
  };
  if (/^e\d+$/i.test(text)) {
    const id = ctx.session.uuid(text);
    const rowId = id ? fromGraph(id) : null;
    if (!rowId) {
      throw new ToolError('not_in_datalake', `L'élément « ${ref} » ne vient pas du DataLake.`, { param, hint: 'cherchez son libellé avec lake_search' });
    }
    return { id: rowId, label: (await labelsOf(ctx, [rowId])).get(rowId) ?? '' };
  }
  const real = decoded(ctx, text);
  // A row id as written in the graph's DataLake property
  const get = ctx.lake.api.get;
  if (typeof get === 'function') {
    const [row] = await get.call(ctx.lake.api, ctx.lake.dossierId, [real]);
    if (row && !isLinkRow(row)) return { id: row.id, label: row.label };
  }
  const graph = ctx.session.resolveElement(text);
  if ('id' in graph) {
    const rowId = fromGraph(graph.id);
    if (rowId) return { id: rowId, label: (await labelsOf(ctx, [rowId])).get(rowId) ?? '' };
  }
  const { hits } = await ctx.lake.api.search(ctx.lake.dossierId, real, { limit: 5, in: 'elements' });
  const rows = hits.filter((h): h is LakeElementRow => !isLinkRow(h));
  const exact = rows.filter((r) => normalizeText(r.label) === normalizeText(real));
  const chosen = exact.length === 1 ? exact[0]! : rows.length === 1 ? rows[0]! : null;
  if (chosen) return { id: chosen.id, label: chosen.label };
  if (rows.length > 0) {
    throw new ToolError('ambiguous', `« ${ref} » désigne plusieurs lignes du DataLake : précisez avec un identifiant.`, {
      param, candidates: rows.map((r) => elementRow(ctx, r)),
    });
  }
  throw new ToolError('not_found', `Aucune ligne « ${ref} » dans le DataLake.`, { param, hint: 'utilisez lake_search' });
}

// ─── Tools ─────────────────────────────────────────────────

const IMPL: Record<LakeToolName, (a: Args, ctx: LakeContext) => Promise<ToolResult>> = {
  async lake_search(a, ctx) {
    const where = (a.in as 'elements' | 'links' | undefined) ?? 'elements';
    const limit = (a.limit as number | undefined) ?? 10;
    const { hits, next } = await ctx.lake.api.search(ctx.lake.dossierId, decoded(ctx, String(a.query)), { limit, in: where });
    const links = hits.filter(isLinkRow);
    const labels = links.length > 0 ? await labelsOf(ctx, links.flatMap((l) => [l.fromId, l.toId])) : new Map<string, string>();
    return compact({
      query: a.query,
      in: where,
      shown: hits.length,
      more: next != null || undefined,
      results: hits.map((h) => isLinkRow(h) ? linkRow(ctx, h, labels) : elementRow(ctx, h)),
      hint: hits.length === 0 ? 'aucun résultat : essayez une autre forme du texte, ou lake_query' : undefined,
    });
  },

  async lake_get(a, ctx) {
    const get = need(ctx, 'get');
    const text = String(a.id).trim();
    if (/^k\d+$/i.test(text)) {
      const id = ctx.session.uuid(text);
      const [row] = id ? await get(ctx.lake.dossierId, [id], { in: 'links' }) : [null];
      if (!row || !isLinkRow(row)) throw new ToolError('not_found', `Aucun lien « ${a.id} » dans le DataLake.`, { param: 'id' });
      return linkRow(ctx, row, await labelsOf(ctx, [row.fromId, row.toId]), true);
    }
    const ref = await resolveRow(ctx, text, 'id');
    const [row] = await get(ctx.lake.dossierId, [ref.id]);
    if (!row || isLinkRow(row)) throw new ToolError('not_found', `Aucune ligne « ${a.id} » dans le DataLake.`, { param: 'id' });
    const out = elementRow(ctx, row, true);
    // Its most frequent contacts, as the DataLake panel lists them
    const contacts = ctx.lake.api.contacts;
    if (typeof contacts === 'function') {
      const c = await contacts.call(ctx.lake.api, ctx.lake.dossierId, row.id, { limit: 5 });
      if (c.total > 0) {
        out.contacts_total = c.total;
        out.top_contacts = c.contacts.map((x) => compact({ ...rowRef(ctx, x.id, x.label), links: x.count }));
      }
    }
    return out;
  },

  async lake_contacts(a, ctx) {
    const contacts = need(ctx, 'contacts');
    const ref = await resolveRow(ctx, String(a.id), 'id');
    const limit = (a.limit as number | undefined) ?? 15;
    const period = periodOf(a);
    const { contacts: list, total } = await contacts(ctx.lake.dossierId, ref.id, { limit, ...(period && { period }) });
    return compact({
      of: rowRef(ctx, ref.id, ref.label),
      period: period ? [a.from, a.to].map((x) => x ?? '…').join(' → ') : undefined,
      total,
      shown: list.length,
      contacts: list.map((c) => compact({
        ...rowRef(ctx, c.id, c.label),
        kind: c.kind,
        in_graph: inGraph(ctx, c.id),
        links: c.count,
        first: fmtTime(c.first),
        last: fmtTime(c.last),
        out: c.out.count || undefined,
        in: c.in.count || undefined,
      })),
    });
  },

  async lake_links(a, ctx) {
    const ra = await resolveRow(ctx, String(a.a), 'a');
    const rb = await resolveRow(ctx, String(a.b), 'b');
    const limit = (a.limit as number | undefined) ?? 20;
    const period = periodOf(a);
    const { links, truncated } = await ctx.lake.api.linksBetween(ctx.lake.dossierId, ra.id, rb.id, {
      limit, ...(period && { period }), ...(a.type ? { types: [String(a.type)] } : {}),
    });
    const labels = new Map([[ra.id, ra.label], [rb.id, rb.label]]);
    return compact({
      a: rowRef(ctx, ra.id, ra.label),
      b: rowRef(ctx, rb.id, rb.label),
      shown: links.length,
      more: truncated || undefined,
      links: links.map((l) => {
        const { from: _f, to: _t, ...rest } = linkRow(ctx, l, labels);
        return compact({ ...rest, direction: l.fromId === ra.id ? 'a→b' : 'b→a' });
      }),
    });
  },

  async lake_activity(a, ctx) {
    const ref = await resolveRow(ctx, String(a.id), 'id');
    const buckets = (a.buckets as number | undefined) ?? 12;
    const of = rowRef(ctx, ref.id, ref.label);
    // Its first and last dated links: ZN's span without a period
    const whole = await ctx.lake.api.histogram(ctx.lake.dossierId, ref.id, 1, undefined);
    if (!whole) return { of, dated_links: 0 };
    const [first, last] = whole.span;
    const asked = periodOf(a);
    // A bound left out is its first or last link, never the far past or future (one slice otherwise)
    const window: LakePeriod | undefined = asked
      ? [asked[0] === -FAR ? first : asked[0], asked[1] === FAR ? last : asked[1]]
      : undefined;
    const res = window && window[0] > window[1] ? null
      : await ctx.lake.api.histogram(ctx.lake.dossierId, ref.id, buckets, window);
    const base = {
      of,
      first: fmtTime(first),
      last: fmtTime(last),
      period: window ? `${fmtTime(window[0])} → ${fmtTime(window[1])}` : undefined,
    };
    if (!res) return compact({ ...base, dated_links: 0 });
    const [t0, t1] = res.span;
    const width = (t1 - t0) / res.counts.length;
    const total = res.counts.reduce((n, c) => n + c, 0);
    const slices = res.counts.map((count, i) => ({ from: t0 + i * width, to: t0 + (i + 1) * width, count }));
    const peak = slices.reduce((m, s) => (s.count > m.count ? s : m), slices[0]!);
    return compact({
      ...base,
      dated_links: total,
      peak: total > 0 ? { from: fmtTime(peak.from), to: fmtTime(peak.to), count: peak.count } : undefined,
      slices: slices.filter((s) => s.count > 0).map((s) => ({ from: fmtTime(s.from), to: fmtTime(s.to), count: s.count })),
    });
  },

  async lake_query(a, ctx) {
    const query = need(ctx, 'query');
    const limit = (a.limit as number | undefined) ?? 20;
    const res = await query(ctx.lake.dossierId, decoded(ctx, String(a.query)), { limit });
    switch (res.status) {
      case 'done':
        if (res.kind === 'elements') {
          return compact({ kind: 'elements', total: res.total, shown: res.rows.length, rows: res.rows.map((r) => elementRow(ctx, r)) });
        } else {
          const labels = await labelsOf(ctx, res.rows.flatMap((l) => [l.fromId, l.toId]));
          return compact({
            kind: 'links', total: res.total, shown: res.rows.length, latest_only: res.partial || undefined,
            rows: res.rows.map((r) => linkRow(ctx, r, labels)),
          });
        }
      // Not answered: own codes, so a refused query is not taken for an invalid call
      case 'invalid':
        return compact({ error: 'query_invalid', message: `Requête illisible : ${res.message}`, position: res.position, hint: 'corrigez la syntaxe ZNQuery' });
      case 'refused':
        return compact({
          error: 'query_refused', message: 'Conditions sans objet sur le DataLake, ou trop larges.',
          refused: res.refused, reached: res.reached, links_over: res.linksOver,
          hint: 'retirez ces conditions, ou restreignez la requête (une période, un élément)',
        });
      case 'needsIndex':
        return {
          error: 'query_needs_index', message: 'Le DataLake n\'a pas l\'index que demande cette requête.',
          missing: res.missing.map((m) => m.path),
          hint: 'essayez lake_search, ou dites à l\'analyste de lancer la requête depuis le panneau Requête',
        };
      case 'scanOnly':
      case 'noIndex':
        return compact({
          error: 'query_needs_scan', message: 'Seule une lecture complète du DataLake répondrait à cette requête.',
          fields: res.status === 'scanOnly' ? res.fields.map((f) => f.field) : undefined,
          hint: 'essayez lake_search, ou dites à l\'analyste de lancer la requête depuis le panneau Requête',
        });
    }
  },
};
