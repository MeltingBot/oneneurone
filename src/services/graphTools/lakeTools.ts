// ─── DataLake tools ─────────────────────────────────────────
//
// Tools the model calls to read the dossier's DataLakes (ZN `api.datalake`):
// its own (contract 6) and the referentials it is attached to (contract 7),
// rows too many for the graph, read by search, card, contacts, links between
// two rows, activity over time, places around a point and ZNQuery.
// Asynchronous, unlike the graph tools; same shape of results (short ids,
// compact JSON). Rows get short ids `d` (element) and `k` (link); a row id
// is unique in its DataLake only, so the session keys them by DataLake. A
// graph element copied from a row stands for that row.

import type { ToolSession } from './session.ts';
import type { Args, JsonSchema, ToolResult } from './tools.ts';
import { ToolError, compact, haversineKm, parseBound, validateAgainst } from './tools.ts';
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

type Bbox = { minLng: number; minLat: number; maxLng: number; maxLat: number };

/** The reads of one DataLake, without the dossier (ZN's `DataLakeReads`, contract 7) */
export interface LakeReads {
  count(sel?: { scope?: string; kind?: string }): Promise<{ elements: number; links: number }>;
  linksBetween(a: string, b: string, o: { period?: LakePeriod; limit: number; types?: string[] }): Promise<{ links: LakeLinkRow[]; truncated: boolean }>;
  histogram(id: string, buckets: number, period?: LakePeriod): Promise<{ counts: number[]; span: LakePeriod } | null>;
  inArea(bbox: Bbox, o: { limit: number; kind?: string }): Promise<{ docs: LakeElementRow[]; truncated: boolean }>;
  search(text: string, o?: { limit?: number; in?: 'elements' | 'links' }): Promise<{ hits: Array<LakeElementRow | LakeLinkRow>; next: string | null }>;
  get(ids: string[], o?: { in?: 'elements' | 'links' }): Promise<Array<LakeElementRow | LakeLinkRow | null>>;
  contacts(id: string, o: { limit: number; period?: LakePeriod }): Promise<{ contacts: LakeContact[]; total: number }>;
  /** `build` (contract 9): the indexes it lacks built first, as ZN's query panel builds them; ignored before */
  query(text: string, o?: { limit?: number; build?: boolean }): Promise<LakeQueryResult>;
  /** Contract 8 */
  linksAmong?(ids: string[], o: { limit: number }): Promise<{ links: LakeLinkRow[]; truncated: boolean }>;
  /** Contract 11: elements per value of a field (those a query finds, or all), through the indexes */
  groupBy?(field: string, o?: { query?: string; order?: 'desc' | 'asc'; limit?: number }): Promise<LakeGroupsResult>;
  /** Contract 11: links per element at one end, with its label */
  linkEnds?(o: { end: 'from' | 'to'; type?: string; order?: 'desc' | 'asc'; limit?: number }): Promise<LakeEndsResult>;
}

/** ZN's `DataLakeGroupsResult` (contract 11) */
export type LakeGroupsResult =
  | { status: 'done'; groups: Array<{ value: string | number | boolean | null; count: number }>; distinct: number; total: number; tied: number; tiesMore: boolean }
  | { status: 'tooMany'; distinct: number }
  | { status: 'links' }
  | Exclude<LakeQueryResult, { status: 'done' }>;

/** ZN's `DataLakeEndsResult` (contract 11) */
export type LakeEndsResult =
  | { status: 'done'; groups: Array<{ id: string; label: string | null; count: number }>; distinct: number; total: number; tied: number; tiesMore: boolean }
  | { status: 'tooMany'; distinct: number };

/** The rows to work on in the DataLake shown (ZN's `DataLakeScope`, contract 8) */
export interface LakeScope {
  referential: string | null;
  source: 'picked' | 'shown' | 'all' | 'none';
  ids: string[];
  total: number;
  /** With source none: its views still read, or a referential not attached */
  reason?: 'reading' | 'unattached';
}

/** Subset of ZN's `DataLakeAPI` (plugin-api.d.ts) the tools use */
export interface LakeAPI {
  version: number;
  originProperty: string;
  available(dossierId: string): Promise<'ready' | 'empty' | 'not-moved' | 'unsupported'>;
  count(dossierId: string, sel?: { scope?: string; kind?: string }): Promise<{ elements: number; links: number }>;
  linksBetween(dossierId: string, a: string, b: string, o: { period?: LakePeriod; limit: number; types?: string[] }):
    Promise<{ links: LakeLinkRow[]; truncated: boolean }>;
  histogram(dossierId: string, id: string, buckets: number, period?: LakePeriod): Promise<{ counts: number[]; span: LakePeriod } | null>;
  inArea(dossierId: string, bbox: Bbox, o: { limit: number; kind?: string }): Promise<{ docs: LakeElementRow[]; truncated: boolean }>;
  search(dossierId: string, text: string, o?: { limit?: number; in?: 'elements' | 'links' }):
    Promise<{ hits: Array<LakeElementRow | LakeLinkRow>; next: string | null }>;
  get?(dossierId: string, ids: string[], o?: { in?: 'elements' | 'links' }): Promise<Array<LakeElementRow | LakeLinkRow | null>>;
  contacts?(dossierId: string, id: string, o: { limit: number; period?: LakePeriod }): Promise<{ contacts: LakeContact[]; total: number }>;
  query?(dossierId: string, text: string, o?: { limit?: number; build?: boolean }): Promise<LakeQueryResult>;
  /** Contract 7 */
  referentials?(dossierId: string): Promise<Array<{ id: string; name: string; elements: number; links: number }>>;
  referential?(dossierId: string, referentialId: string): LakeReads;
  copyOrigin?(element: { properties: Array<{ key: string; value: unknown }> }): { id: string; referential: string | null } | null;
  show?(dossierId: string, target: { element: string; referential?: string | null }): Promise<boolean>;
  /** Contract 8 */
  linksAmong?(dossierId: string, ids: string[], o: { limit: number }): Promise<{ links: LakeLinkRow[]; truncated: boolean }>;
  /** Contract 11 */
  groupBy?(dossierId: string, field: string, o?: { query?: string; order?: 'desc' | 'asc'; limit?: number }): Promise<LakeGroupsResult>;
  linkEnds?(dossierId: string, o: { end: 'from' | 'to'; type?: string; order?: 'desc' | 'asc'; limit?: number }): Promise<LakeEndsResult>;
  scope?(dossierId: string, o: { limit: number }): Promise<LakeScope | null>;
  onScopeChange?(dossierId: string, cb: () => void): () => void;
  /** Contract 10: rows selected in a DataLake on the analyst's click; past 500, the query opened in ZN's query panel */
  select?(dossierId: string, target: { referential?: string | null; ids?: string[]; query?: string }): Promise<
    | { status: 'picked'; count: number } | { status: 'query'; total: number | null }
    | { status: 'invalid'; message: string } | { status: 'refused' }>;
}

/** Contract of `api.datalake` the tools need on the dossier's own DataLake (get, contacts, query) */
export const LAKE_CONTRACT = 6;
/** Contract that reads the referentials the dossier is attached to */
export const LAKE_REFERENTIALS_CONTRACT = 7;
/** Id of the dossier's own DataLake among the sources; a referential's is its own id */
export const DOSSIER_LAKE_ID = 'dossier';

/** One DataLake the tools read: the dossier's own, or a referential */
export interface LakeSource {
  id: string;
  name: string;
  reads: LakeReads;
}

/** The dossier's DataLakes with rows, ready to be read by the tools */
export interface LakeAccess {
  /** The one the analyst's view shows first, when known */
  lakes: LakeSource[];
  /** Id of the DataLake the analyst's view shows (contract 8), when it is among them */
  shown?: string;
  /** Property of a graph copy holding its row's id (`DataLake`) */
  originProperty: string;
  /** Where a graph copy comes from (contract 7); else read from its properties */
  copyOrigin?: (element: { properties: Array<{ key: string; value: unknown }> }) => { id: string; referential: string | null } | null;
}

// ─── Definitions ───────────────────────────────────────────

export const LAKE_TOOL_NAMES = ['lake_search', 'lake_get', 'lake_near', 'lake_contacts', 'lake_links', 'lake_query', 'lake_group', 'lake_activity'] as const;
export type LakeToolName = typeof LAKE_TOOL_NAMES[number];

export function isLakeTool(name: string): name is LakeToolName {
  return (LAKE_TOOL_NAMES as readonly string[]).includes(name);
}

const S = { type: 'string' as const };
const int = (minimum: number, maximum: number) => ({ type: 'integer' as const, minimum, maximum });
const num = (minimum: number, maximum: number) => ({ type: 'number' as const, minimum, maximum });

export const LAKE_TOOL_SCHEMAS: Record<LakeToolName, JsonSchema> = {
  lake_search: {
    type: 'object',
    properties: { query: S, in: { type: 'string', enum: ['elements', 'links'] }, lake: S, limit: int(1, 20) },
    required: ['query'], additionalProperties: false,
  },
  lake_get: { type: 'object', properties: { id: S }, required: ['id'], additionalProperties: false },
  lake_near: {
    type: 'object',
    properties: { lat: num(-90, 90), lng: num(-180, 180), km: num(0.01, 200), kind: S, lake: S, limit: int(1, 50) },
    required: ['lat', 'lng', 'km'], additionalProperties: false,
  },
  lake_contacts: { type: 'object', properties: { id: S, from: S, to: S, limit: int(1, 30) }, required: ['id'], additionalProperties: false },
  lake_links: {
    type: 'object',
    properties: { a: S, b: S, from: S, to: S, type: S, limit: int(1, 50) },
    required: ['a', 'b'], additionalProperties: false,
  },
  lake_query: { type: 'object', properties: { query: S, lake: S, limit: int(1, 50) }, required: ['query'], additionalProperties: false },
  lake_group: {
    type: 'object',
    properties: {
      field: S, query: S, end: { type: 'string', enum: ['from', 'to'] }, type: S,
      order: { type: 'string', enum: ['most', 'fewest'] }, lake: S, limit: int(1, 50),
    },
    additionalProperties: false,
  },
  lake_activity: { type: 'object', properties: { id: S, from: S, to: S, buckets: int(2, 24) }, required: ['id'], additionalProperties: false },
};

/** Whether a DataLake tool can run on these DataLakes: lake_group needs one that groups (contract 11) */
export function lakeToolAvailable(name: string, lake: LakeAccess): boolean {
  if (name !== 'lake_group') return true;
  return lake.lakes.some((l) => typeof l.reads.groupBy === 'function' && typeof l.reads.linkEnds === 'function');
}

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
/** Properties of a link in a list (lake_links, lake_query), and their length: lake_get gives them all */
const LINK_PROPS = 6;
const LINK_PROP_MAX = 80;
const FAR = 8.64e15;
/** Rows read in the box around a point before keeping those within the radius */
const NEAR_READ = 2000;
/** Property of a graph element copied from a referential: ZN's REFERENTIAL_ID_PROPERTY (contract 6 hosts) */
const REFERENTIAL_PROPERTY = 'DataLakeRef';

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
    return { error: 'datalake_failed', message: `Lecture du DataLake impossible : ${errText(err)}` };
  }
}

// ─── Helpers ───────────────────────────────────────────────

const errText = (err: unknown) => err instanceof Error ? err.message : String(err);

/** Session key of a row: its DataLake, then its id (ids are unique in one DataLake only) */
const rowKey = (lakeId: string, rowId: string) => `${lakeId}/${rowId}`;
export function splitKey(key: string): { lakeId: string; rowId: string } {
  const i = key.indexOf('/');
  return { lakeId: key.slice(0, i), rowId: key.slice(i + 1) };
}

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

const decoded = (ctx: LakeContext, text: string) => ctx.decode ? ctx.decode(text) : text;

/** Name of the DataLake on each row, when there are several */
const lakeTag = (ctx: LakeContext, lake: LakeSource) => ctx.lake.lakes.length > 1 ? lake.name : undefined;

function lakeById(ctx: LakeContext, id: string): LakeSource | null {
  return ctx.lake.lakes.find((l) => l.id === id) ?? null;
}

/** The DataLakes a call reads: the one named by `lake` (its name or id), or all */
function lakesFor(ctx: LakeContext, raw: unknown): LakeSource[] {
  if (typeof raw !== 'string' || !raw.trim()) return ctx.lake.lakes;
  // The name as the model wrote it may be a pseudonym
  const name = decoded(ctx, raw.trim());
  const key = normalizeText(name);
  const exact = ctx.lake.lakes.find((l) => l.id === name || normalizeText(l.name) === key);
  if (exact) return [exact];
  const partial = key ? ctx.lake.lakes.filter((l) => normalizeText(l.name).includes(key)) : [];
  if (partial.length === 1) return partial;
  if (partial.length > 1) throw new ToolError('ambiguous_lake', `« ${raw} » désigne plusieurs DataLakes : donnez son nom entier.`, { lakes: partial.map((l) => l.name) });
  throw new ToolError('unknown_lake', `Aucun DataLake « ${raw} ».`, { lakes: ctx.lake.lakes.map((l) => l.name) });
}

/** The DataLake row a graph element was copied from: its session key, or null */
function copyKey(ctx: LakeContext, props: [string, string][]): string | null {
  const origin = ctx.lake.copyOrigin
    ? ctx.lake.copyOrigin({ properties: props.map(([key, value]) => ({ key, value })) })
    : (() => {
      const id = props.find(([k]) => k === ctx.lake.originProperty)?.[1];
      return id ? { id, referential: props.find(([k]) => k === REFERENTIAL_PROPERTY)?.[1] || null } : null;
    })();
  return origin ? rowKey(origin.referential ?? DOSSIER_LAKE_ID, origin.id) : null;
}

/** Graph elements copied from a DataLake row, by row key (cached per index) */
const originCache = new WeakMap<object, { access: LakeAccess; map: Map<string, string> }>();
function graphCopies(ctx: LakeContext): Map<string, string> {
  const index = ctx.session.index;
  const hit = originCache.get(index);
  if (hit && hit.access === ctx.lake) return hit.map;
  const map = new Map<string, string>();
  for (const e of index.elements.values()) {
    const key = copyKey(ctx, e.props);
    if (key && !map.has(key)) map.set(key, e.id);
  }
  originCache.set(index, { access: ctx.lake, map });
  return map;
}

/** The graph element copied from a row: its short id */
function inGraph(ctx: LakeContext, lake: LakeSource, rowId: string): string | undefined {
  const id = graphCopies(ctx).get(rowKey(lake.id, rowId));
  return id ? ctx.session.short('e', id) : undefined;
}

function rowRef(ctx: LakeContext, lake: LakeSource, rowId: string, label: string) {
  return compact({ id: ctx.session.lakeShort(rowKey(lake.id, rowId), label), label: label || undefined });
}

function props(row: { properties?: Record<string, unknown> }, out: Record<string, unknown>): void {
  const list = Object.entries(row.properties ?? {}).filter(([, v]) => v != null && v !== '');
  if (list.length === 0) return;
  out.properties = Object.fromEntries(list.slice(0, MAX_PROPS).map(([k, v]) => [k, truncateText(valueText(v), PROP_MAX)]));
  if (list.length > MAX_PROPS) out.other_properties = list.slice(MAX_PROPS).map(([k]) => k);
}

function elementRow(ctx: LakeContext, lake: LakeSource, row: LakeElementRow, full = false): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: ctx.session.lakeShort(rowKey(lake.id, row.id), row.label),
    label: row.label,
    kind: row.kind,
    date: fmtTime(row.t),
    lake: lakeTag(ctx, lake),
    in_graph: inGraph(ctx, lake, row.id),
  };
  if (full) {
    if (row.geo) out.geo = { lat: row.geo.lat, lng: row.geo.lng };
    if (row.of) out.position_of = ctx.session.lakeShort(rowKey(lake.id, row.of), '');
    out.source = row.source ? truncateText(row.source, PROP_MAX) : undefined;
    out.notes = row.notes ? truncateText(row.notes, NOTES_MAX) : undefined;
    props(row, out);
  }
  return compact(out);
}

/** Properties shown per site: common ones, and those that vary with their distinct values */
const SITE_PROPS = 10;
const SITE_VALUES = 6;
const SITE_VALUE_MAX = 80;

/**
 * Element rows of a list, one entry per site: rows of the same DataLake,
 * label and place (several operators or systems of one mast) are one entry,
 * its id the first row's, with how many rows, the properties they share
 * (common) and, for those that differ, their distinct values (varies). A
 * row alone keeps its properties. Order: that of the first row of each site.
 */
function siteEntries(ctx: LakeContext, items: Array<{ lake: LakeSource; row: LakeElementRow; extra?: Record<string, unknown> }>, limit = Infinity): { entries: Record<string, unknown>[]; sites: number } {
  const groups = new Map<string, typeof items>();
  for (const it of items) {
    const g = it.row.geo;
    const key = `${it.lake.id}\u0000${it.row.label}\u0000${g ? `${g.lat.toFixed(5)},${g.lng.toFixed(5)}` : ''}`;
    const list = groups.get(key);
    if (list) list.push(it);
    else groups.set(key, [it]);
  }
  const value = (v: unknown) => truncateText(valueText(v), SITE_VALUE_MAX);
  const filled = (v: unknown) => v != null && v !== '';
  // Short ids are issued for the entries kept only
  const entries = [...groups.values()].slice(0, limit).map((list) => {
    const first = list[0]!;
    const out = elementRow(ctx, first.lake, first.row);
    // Short ids of the other rows, for their cards (lake_get)
    const others = list.slice(1, 6).map((x) => ctx.session.lakeShort(rowKey(x.lake.id, x.row.id), x.row.label));
    const keys = [...new Set(list.flatMap((x) => Object.keys(x.row.properties ?? {})))];
    const common: Array<[string, string]> = [];
    const varies: Array<[string, string[]]> = [];
    for (const k of keys) {
      const values = [...new Set(list.map((x) => x.row.properties?.[k]).filter(filled).map(value))];
      if (values.length === 0) continue;
      if (values.length === 1 && list.every((x) => filled(x.row.properties?.[k]))) common.push([k, values[0]!]);
      else varies.push([k, values.slice(0, SITE_VALUES)]);
    }
    return compact({
      ...out,
      in_graph: out.in_graph ?? list.map((x) => inGraph(ctx, x.lake, x.row.id)).find(Boolean),
      ...first.extra,
      rows: list.length > 1 ? list.length : undefined,
      other_ids: others.length > 0 ? others : undefined,
      [list.length > 1 ? 'common' : 'properties']: common.length > 0 ? Object.fromEntries(common.slice(0, SITE_PROPS)) : undefined,
      varies: varies.length > 0 ? Object.fromEntries(varies.slice(0, SITE_PROPS)) : undefined,
    });
  });
  return { entries, sites: groups.size };
}

/** Labels of rows of one DataLake (the ends of links), read at once */
async function labelsOf(ctx: LakeContext, lake: LakeSource, ids: Iterable<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const known = ctx.session.lakeLabel(rowKey(lake.id, id));
    if (known) out.set(id, known);
    else missing.push(id);
  }
  if (missing.length > 0) {
    const rows = await lake.reads.get(missing);
    for (const r of rows) if (r && 'label' in r && typeof r.label === 'string') out.set(r.id, r.label);
  }
  return out;
}

function linkRow(ctx: LakeContext, lake: LakeSource, row: LakeLinkRow, labels: Map<string, string>, full = false): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: ctx.session.short('k', rowKey(lake.id, row.id)),
    from: rowRef(ctx, lake, row.fromId, labels.get(row.fromId) ?? ''),
    to: rowRef(ctx, lake, row.toId, labels.get(row.toId) ?? ''),
    at: fmtTime(row.at),
    type: row.type,
    label: row.label && row.label !== row.type ? row.label : undefined,
    lake: lakeTag(ctx, lake),
  };
  if (full) {
    if (row.geo) out.geo = { lat: row.geo.lat, lng: row.geo.lng };
    out.source = row.source ? truncateText(row.source, PROP_MAX) : undefined;
    out.notes = row.notes ? truncateText(row.notes, NOTES_MAX) : undefined;
    props(row, out);
  } else {
    // A link's own facts (a function, a role, an amount) are often in its properties: a few, short, in lists too
    const list = Object.entries(row.properties ?? {}).filter(([, v]) => v != null && v !== '');
    if (list.length > 0) {
      out.properties = Object.fromEntries(list.slice(0, LINK_PROPS).map(([k, v]) => [k, truncateText(valueText(v), LINK_PROP_MAX)]));
      if (list.length > LINK_PROPS) out.other_properties = list.length - LINK_PROPS;
    }
  }
  return compact(out);
}

const isLinkRow = (r: LakeElementRow | LakeLinkRow): r is LakeLinkRow => 'fromId' in r && 'toId' in r;

interface ResolvedRow { lake: LakeSource; id: string; label: string }

/** A row key handed out: its DataLake (still read) and id */
async function fromKey(ctx: LakeContext, key: string, ref: string, param: string): Promise<ResolvedRow> {
  const { lakeId, rowId } = splitKey(key);
  const lake = lakeById(ctx, lakeId);
  if (!lake) throw new ToolError('not_in_datalake', `« ${ref} » vient d'un DataLake que la discussion ne lit pas.`, { param });
  const label = ctx.session.lakeLabel(key) || (await labelsOf(ctx, lake, [rowId])).get(rowId) || '';
  return { lake, id: rowId, label };
}

/**
 * Element row designated by the model: a short id (d4), a graph element
 * copied from a row (e12 or its label), a row id, or a label the DataLakes
 * find once.
 */
async function resolveRow(ctx: LakeContext, ref: string, param: string): Promise<ResolvedRow> {
  const text = String(ref ?? '').trim();
  if (/^s\d+$/i.test(text)) {
    throw new ToolError('set_not_element', `« ${ref} » est un ensemble du graphe, ce paramètre attend une ligne du DataLake.`, { param });
  }
  if (/^k\d+$/i.test(text)) {
    throw new ToolError('link_not_element', `« ${ref} » est un lien du DataLake, ce paramètre attend un élément.`, { param, hint: 'lake_get sur ce lien donne ses deux bouts' });
  }
  if (/^d\d+$/i.test(text)) {
    const key = ctx.session.uuid(text);
    if (!key) throw new ToolError('not_found', `Aucune ligne « ${ref} » dans cette conversation.`, { param, hint: 'utilisez lake_search' });
    return fromKey(ctx, key, ref, param);
  }
  // A graph element: the row it was copied from
  const fromGraph = (elementId: string) => {
    const e = ctx.session.index.elements.get(elementId);
    return e ? copyKey(ctx, e.props) : null;
  };
  if (/^e\d+$/i.test(text)) {
    const id = ctx.session.uuid(text);
    const key = id ? fromGraph(id) : null;
    if (!key) throw new ToolError('not_in_datalake', `L'élément « ${ref} » ne vient pas d'un DataLake.`, { param, hint: 'cherchez son libellé avec lake_search' });
    return fromKey(ctx, key, ref, param);
  }
  const real = decoded(ctx, text);
  // A DataLake that cannot be read: the others answer, and it is said if nothing is found
  const failed = new Map<string, string>();
  // A row id as written in the graph's DataLake property
  const byId: ResolvedRow[] = [];
  for (const lake of ctx.lake.lakes) {
    try {
      const [row] = await lake.reads.get([real]);
      if (row && !isLinkRow(row)) byId.push({ lake, id: row.id, label: row.label });
    } catch (err) { failed.set(lake.name, errText(err)); }
  }
  if (byId.length === 1) return byId[0]!;
  const graph = ctx.session.resolveElement(text);
  if ('id' in graph) {
    const key = fromGraph(graph.id);
    if (key && lakeById(ctx, splitKey(key).lakeId)) return fromKey(ctx, key, ref, param);
  }
  const rows: Array<{ lake: LakeSource; row: LakeElementRow }> = [];
  for (const lake of ctx.lake.lakes) {
    try {
      const { hits } = await lake.reads.search(real, { limit: 5, in: 'elements' });
      for (const h of hits) if (!isLinkRow(h)) rows.push({ lake, row: h });
    } catch (err) { failed.set(lake.name, errText(err)); }
  }
  const exact = rows.filter((r) => normalizeText(r.row.label) === normalizeText(real));
  const chosen = exact.length === 1 ? exact[0]! : rows.length === 1 ? rows[0]! : null;
  if (chosen) return { lake: chosen.lake, id: chosen.row.id, label: chosen.row.label };
  if (rows.length > 0 || byId.length > 1) {
    throw new ToolError('ambiguous', `« ${ref} » désigne plusieurs lignes : précisez avec un identifiant.`, {
      param,
      candidates: [...byId.map((r) => rowRef(ctx, r.lake, r.id, r.label)), ...rows.map((r) => elementRow(ctx, r.lake, r.row))].slice(0, 8),
    });
  }
  if (failed.size === ctx.lake.lakes.length) {
    throw new ToolError('datalake_failed', `Lecture impossible : ${[...failed].map(([l, m]) => `${l} (${m})`).join(' ; ')}`, { param });
  }
  throw new ToolError('not_found', `Aucune ligne « ${ref} » dans les DataLakes.`, compact({
    param, hint: 'utilisez lake_search', failed: failed.size > 0 ? [...failed.keys()] : undefined,
  }));
}

/**
 * Boxes (degrees) holding the circle of `km` around `centre`: one, or two
 * across the ±180° meridian; all longitudes when the circle reaches a pole.
 */
export function nearBoxes(centre: { lat: number; lng: number }, km: number): Bbox[] {
  const dLat = km / 111.32;
  const minLat = Math.max(-90, centre.lat - dLat);
  const maxLat = Math.min(90, centre.lat + dLat);
  const cos = Math.cos(centre.lat * Math.PI / 180);
  const dLng = cos > 1e-9 ? km / (111.32 * cos) : 360;
  if (minLat <= -90 || maxLat >= 90 || dLng >= 180) return [{ minLat, maxLat, minLng: -180, maxLng: 180 }];
  const minLng = centre.lng - dLng;
  const maxLng = centre.lng + dLng;
  if (minLng < -180) return [{ minLat, maxLat, minLng: minLng + 360, maxLng: 180 }, { minLat, maxLat, minLng: -180, maxLng }];
  if (maxLng > 180) return [{ minLat, maxLat, minLng, maxLng: 180 }, { minLat, maxLat, minLng: -180, maxLng: maxLng - 360 }];
  return [{ minLat, maxLat, minLng, maxLng }];
}

/** Runs `fn` on each DataLake; one that fails is reported, the others still answer */
async function onEach<T>(ctx: LakeContext, lakes: LakeSource[], fn: (lake: LakeSource) => Promise<T>) {
  const done: Array<{ lake: LakeSource; value: T }> = [];
  const failed: Array<{ lake: string; message: string }> = [];
  for (const lake of lakes) {
    try {
      done.push({ lake, value: await fn(lake) });
    } catch (err) {
      failed.push({ lake: lake.name, message: errText(err) });
    }
  }
  if (done.length === 0 && failed.length > 0) {
    throw new ToolError('datalake_failed', `Lecture impossible : ${failed.map((f) => `${f.lake} (${f.message})`).join(' ; ')}`);
  }
  return { done, failed: ctx.lake.lakes.length > 1 && failed.length > 0 ? failed : undefined };
}

/** Why ZN did not answer a query, as a tool error (own codes: not an invalid call) */
function queryRefusal(res: Exclude<LakeQueryResult, { status: 'done' }>): Record<string, unknown> {
  const hint = 'essayez lake_search ou lake_near, ou dites à l\'analyste de lancer la requête depuis le panneau Requête';
  switch (res.status) {
    case 'invalid':
      return compact({ error: 'query_invalid', message: `Requête illisible : ${res.message}`, position: res.position, hint: 'corrigez la syntaxe ZNQuery' });
    case 'refused':
      return compact({
        error: 'query_refused', message: 'Conditions sans objet sur le DataLake, ou trop larges.',
        refused: res.refused, reached: res.reached, links_over: res.linksOver,
        hint: 'retirez ces conditions, ou restreignez la requête (une période, un élément)',
      });
    case 'needsIndex':
      return { error: 'query_needs_index', message: 'Le DataLake n\'a pas l\'index que demande cette requête.', missing: res.missing.map((m) => m.path), hint };
    case 'scanOnly':
    case 'noIndex':
      return compact({
        error: 'query_needs_scan', message: 'Seule une lecture complète du DataLake répondrait à cette requête.',
        fields: res.status === 'scanOnly' ? res.fields.map((f) => f.field) : undefined, hint,
      });
  }
}

// ─── Tools ─────────────────────────────────────────────────

/** Why a grouping is not answered, as the model reads it */
function groupRefusal(res: Exclude<LakeGroupsResult, { status: 'done' }> | Exclude<LakeEndsResult, { status: 'done' }>): Record<string, unknown> {
  if (res.status === 'tooMany') return { error: 'group_too_many', message: `Trop de valeurs distinctes pour un regroupement (${res.distinct} au moins) : un identifiant ?`, hint: 'regroupez par un autre champ' };
  if (res.status === 'links') return { error: 'group_links', message: 'La requête porte sur des liens : field regroupe des éléments.', hint: 'pour compter des liens par élément, utilisez end (et type)' };
  return queryRefusal(res);
}

const IMPL: Record<LakeToolName, (a: Args, ctx: LakeContext) => Promise<ToolResult>> = {
  async lake_search(a, ctx) {
    const where = (a.in as 'elements' | 'links' | undefined) ?? 'elements';
    const limit = (a.limit as number | undefined) ?? 10;
    const text = decoded(ctx, String(a.query));
    const { done, failed } = await onEach(ctx, lakesFor(ctx, a.lake), async (lake) => {
      const { hits, next } = await lake.reads.search(text, { limit, in: where });
      const links = hits.filter(isLinkRow);
      const labels = links.length > 0 ? await labelsOf(ctx, lake, links.flatMap((l) => [l.fromId, l.toId])) : new Map<string, string>();
      const elements = siteEntries(ctx, hits.filter((h): h is LakeElementRow => !isLinkRow(h)).map((row) => ({ lake, row }))).entries;
      return { rows: [...elements, ...links.map((h) => linkRow(ctx, lake, h, labels))], more: next != null };
    });
    const results = done.flatMap((d) => d.value.rows);
    return compact({
      query: a.query,
      in: where,
      shown: results.length,
      more: done.some((d) => d.value.more) || undefined,
      results,
      failed,
      hint: results.length === 0 ? 'aucun résultat : essayez une autre forme du texte, ou lake_query' : undefined,
    });
  },

  async lake_get(a, ctx) {
    const text = String(a.id).trim();
    if (/^k\d+$/i.test(text)) {
      const key = ctx.session.uuid(text);
      const { lakeId, rowId } = key ? splitKey(key) : { lakeId: '', rowId: '' };
      const lake = lakeById(ctx, lakeId);
      const [row] = lake ? await lake.reads.get([rowId], { in: 'links' }) : [null];
      if (!lake || !row || !isLinkRow(row)) throw new ToolError('not_found', `Aucun lien « ${a.id} » dans les DataLakes.`, { param: 'id' });
      return linkRow(ctx, lake, row, await labelsOf(ctx, lake, [row.fromId, row.toId]), true);
    }
    const ref = await resolveRow(ctx, text, 'id');
    const [row] = await ref.lake.reads.get([ref.id]);
    if (!row || isLinkRow(row)) throw new ToolError('not_found', `Aucune ligne « ${a.id} » dans le DataLake.`, { param: 'id' });
    const out = elementRow(ctx, ref.lake, row, true);
    // Its most frequent contacts, as the DataLake panel lists them
    const c = await ref.lake.reads.contacts(row.id, { limit: 5 });
    if (c.total > 0) {
      out.contacts_total = c.total;
      out.top_contacts = c.contacts.map((x) => compact({ ...rowRef(ctx, ref.lake, x.id, x.label), links: x.count }));
    }
    return out;
  },

  async lake_near(a, ctx) {
    const centre = { lat: a.lat as number, lng: a.lng as number };
    const km = a.km as number;
    const limit = (a.limit as number | undefined) ?? 20;
    // The boxes around the circle, then the rows within the radius, nearest first
    const boxes = nearBoxes(centre, km);
    const kind = typeof a.kind === 'string' ? decoded(ctx, a.kind) : undefined;
    const { done, failed } = await onEach(ctx, lakesFor(ctx, a.lake), async (lake) => {
      const seen = new Set<string>();
      const within: Array<{ d: LakeElementRow; dist: number }> = [];
      let truncated = false;
      for (const bbox of boxes) {
        const res = await lake.reads.inArea(bbox, { limit: NEAR_READ, ...(kind && { kind }) });
        truncated ||= res.truncated;
        for (const d of res.docs) {
          if (!d.geo || seen.has(d.id)) continue;
          seen.add(d.id);
          const dist = haversineKm(centre, d.geo);
          if (dist <= km) within.push({ d, dist });
        }
      }
      return { lake, within, truncated };
    });
    const all = done.flatMap((x) => x.value.within.map((w) => ({ ...w, lake: x.value.lake }))).sort((x, y) => x.dist - y.dist);
    const truncated = done.some((x) => x.value.truncated);
    // One entry per site (rows of one mast), nearest first
    const { entries: shown, sites } = siteEntries(ctx, all.map((x) => ({ lake: x.lake, row: x.d, extra: { distance_km: Math.round(x.dist * 100) / 100 } })), limit);
    return compact({
      centre,
      km,
      kind,
      found: truncated ? undefined : all.length,
      found_at_least: truncated ? all.length : undefined,
      sites: truncated ? undefined : sites,
      sites_at_least: truncated ? sites : undefined,
      shown: shown.length,
      results: shown,
      failed,
      // Over the rows read, the box gives them in index order: the nearest may be missing
      hint: truncated
        ? `résultat partiel : la zone a plus de ${NEAR_READ} lignes, les plus proches peuvent manquer ; réduisez km ou précisez kind avant de conclure`
        : all.length === 0 ? 'aucune ligne localisée dans ce rayon : élargissez km, ou vérifiez kind' : undefined,
    });
  },

  async lake_contacts(a, ctx) {
    const ref = await resolveRow(ctx, String(a.id), 'id');
    const limit = (a.limit as number | undefined) ?? 15;
    const period = periodOf(a);
    const { contacts: list, total } = await ref.lake.reads.contacts(ref.id, { limit, ...(period && { period }) });
    return compact({
      of: rowRef(ctx, ref.lake, ref.id, ref.label),
      period: period ? [a.from, a.to].map((x) => x ?? '…').join(' → ') : undefined,
      total,
      shown: list.length,
      contacts: list.map((c) => compact({
        ...rowRef(ctx, ref.lake, c.id, c.label),
        kind: c.kind,
        in_graph: inGraph(ctx, ref.lake, c.id),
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
    if (ra.lake.id !== rb.lake.id) {
      throw new ToolError('different_lakes', `« ${a.a} » et « ${a.b} » sont dans deux DataLakes différents : aucun lien ne les relie.`, {
        a: ra.lake.name, b: rb.lake.name,
      });
    }
    const lake = ra.lake;
    const limit = (a.limit as number | undefined) ?? 20;
    const period = periodOf(a);
    const { links, truncated } = await lake.reads.linksBetween(ra.id, rb.id, {
      limit, ...(period && { period }), ...(a.type ? { types: [String(a.type)] } : {}),
    });
    const labels = new Map([[ra.id, ra.label], [rb.id, rb.label]]);
    return compact({
      a: rowRef(ctx, lake, ra.id, ra.label),
      b: rowRef(ctx, lake, rb.id, rb.label),
      shown: links.length,
      more: truncated || undefined,
      links: links.map((l) => {
        const { from: _f, to: _t, ...rest } = linkRow(ctx, lake, l, labels);
        return compact({ ...rest, direction: l.fromId === ra.id ? 'a→b' : 'b→a' });
      }),
    });
  },

  async lake_query(a, ctx) {
    const limit = (a.limit as number | undefined) ?? 20;
    const text = decoded(ctx, String(a.query));
    const { done, failed } = await onEach(ctx, lakesFor(ctx, a.lake), async (lake) => {
      // The indexes it lacks built by ZN (contract 9), as its query panel would: a count answered, not refused
      const res = await lake.reads.query(text, { limit, build: true });
      if (res.status !== 'done') return { lake, refusal: queryRefusal(res) };
      if (res.kind === 'elements') {
        // total: the rows matching; rows: those of the page read, one entry per site
        const { entries } = siteEntries(ctx, res.rows.map((row) => ({ lake, row })));
        ctx.session.noteLakeQuery(lake.id, text, res.total);
        return { lake, answer: compact({ lake: lakeTag(ctx, lake), kind: 'elements', total: res.total, read: res.rows.length, shown: entries.length, rows: entries }) };
      }
      const labels = await labelsOf(ctx, lake, res.rows.flatMap((l) => [l.fromId, l.toId]));
      return {
        lake,
        answer: compact({
          lake: lakeTag(ctx, lake), kind: 'links', total: res.total, shown: res.rows.length, latest_only: res.partial || undefined,
          rows: res.rows.map((r) => linkRow(ctx, lake, r, labels)),
          // A field the links lack finds nothing, silently: the usual slips told
          hint: res.total === 0
            ? 'aucun lien : le type d\'un lien se filtre par label (label = "…" ou CONTAINS), pas par type ; une propriété par son nom exact (lake_links ou lake_get sur un lien les montre)'
            : undefined,
        }),
      };
    });
    const answers = done.flatMap((d) => d.value.answer ? [d.value.answer] : []);
    const refusals = done.flatMap((d) => d.value.refusal ? [{ ...d.value.refusal, lake: lakeTag(ctx, d.value.lake) }] : []);
    // None answered: the refusal, as one DataLake gives it
    if (answers.length === 0) return compact({ ...refusals[0]!, others: refusals.length > 1 ? refusals.slice(1) : undefined, failed });
    if (answers.length === 1 && refusals.length === 0) return compact({ ...answers[0]!, failed });
    return compact({ results: answers, not_answered: refusals, failed });
  },

  async lake_group(a, ctx) {
    const limit = (a.limit as number | undefined) ?? 10;
    const order = a.order === 'fewest' ? 'asc' as const : 'desc' as const;
    const field = typeof a.field === 'string' && a.field.trim() !== '' ? decoded(ctx, a.field.trim()) : null;
    const end = a.end === 'from' || a.end === 'to' ? a.end : null;
    if ((field === null) === (end === null)) {
      return { error: 'group_args', message: 'Donnez field (éléments par valeur d\'un champ) ou end (liens par élément), l\'un des deux.' };
    }
    const lakes = lakesFor(ctx, a.lake).filter((l) => typeof l.reads.groupBy === 'function' && typeof l.reads.linkEnds === 'function');
    if (lakes.length === 0) return { error: 'group_unsupported', message: 'Ce ZeroNeurone ne compte pas par valeur sur le DataLake.' };
    const { done, failed } = await onEach(ctx, lakes, async (lake) => {
      if (field !== null) {
        const query = typeof a.query === 'string' && a.query.trim() !== '' ? decoded(ctx, a.query) : undefined;
        const res = await lake.reads.groupBy!(field, { ...(query && { query }), order, limit });
        if (res.status !== 'done') return { lake, refusal: groupRefusal(res) };
        return {
          lake,
          answer: compact({
            lake: lakeTag(ctx, lake), field, order: a.order === 'fewest' ? 'fewest' : 'most', groups: res.groups.map((g) => ({ value: g.value, count: g.count })),
            distinct_values: res.distinct, counted: res.total, tied_with_first: res.tied, more_tied: res.tiesMore || undefined,
          }),
        };
      }
      const type = typeof a.type === 'string' && a.type.trim() !== '' ? decoded(ctx, a.type.trim()) : undefined;
      const res = await lake.reads.linkEnds!({ end: end!, ...(type && { type }), order, limit });
      if (res.status !== 'done') return { lake, refusal: groupRefusal(res) };
      return {
        lake,
        answer: compact({
          lake: lakeTag(ctx, lake), end, type, order: a.order === 'fewest' ? 'fewest' : 'most',
          elements: res.groups.map((g) => ({ ...rowRef(ctx, lake, g.id, g.label ?? ''), links: g.count })),
          elements_with_links: res.distinct, links_counted: res.total, tied_with_first: res.tied, more_tied: res.tiesMore || undefined,
          note: order === 'asc' ? 'un élément sans aucun lien de ce côté n\'est pas compté' : undefined,
        }),
      };
    });
    const answers = done.flatMap((d) => d.value.answer ? [d.value.answer] : []);
    const refusals = done.flatMap((d) => d.value.refusal ? [{ ...d.value.refusal, lake: lakeTag(ctx, d.value.lake) }] : []);
    if (answers.length === 0) return compact({ ...refusals[0]!, others: refusals.length > 1 ? refusals.slice(1) : undefined, failed });
    if (answers.length === 1 && refusals.length === 0) return compact({ ...answers[0]!, failed });
    return compact({ results: answers, not_answered: refusals, failed });
  },

  async lake_activity(a, ctx) {
    const ref = await resolveRow(ctx, String(a.id), 'id');
    const buckets = (a.buckets as number | undefined) ?? 12;
    const of = rowRef(ctx, ref.lake, ref.id, ref.label);
    // Its first and last dated links: ZN's span without a period
    const whole = await ref.lake.reads.histogram(ref.id, 1, undefined);
    if (!whole) return { of, dated_links: 0 };
    const [first, last] = whole.span;
    const asked = periodOf(a);
    // A bound left out is its first or last link, never the far past or future (one slice otherwise)
    const window: LakePeriod | undefined = asked
      ? [asked[0] === -FAR ? first : asked[0], asked[1] === FAR ? last : asked[1]]
      : undefined;
    const res = window && window[0] > window[1] ? null : await ref.lake.reads.histogram(ref.id, buckets, window);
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
};
