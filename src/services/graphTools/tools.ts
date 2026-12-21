// ─── Graph tools ────────────────────────────────────────────
//
// Tools the model calls to read a dossier without receiving it: each call
// returns a short JSON result (sizes, distributions, samples, short ids).
// Schemas live here; descriptions are prompt text and live in
// prompts/graph-tools.md (see parseToolDescriptions).

import type { IndexedElement, LatLng } from './graphIndex.ts';
import { ToolSession } from './session.ts';
import type { NamedSet } from './session.ts';
import { intermediaries, neighborhood, shortestPath } from './algorithms.ts';
import { normalizeText, normalizeIdentifier, truncateText } from './text.ts';
import { levenshteinSimilarity } from '../../utils/levenshtein.ts';

// ─── Definitions ───────────────────────────────────────────

type JsonProperty = {
  type: 'string' | 'integer' | 'number' | 'array' | 'boolean';
  enum?: string[];
  minimum?: number;
  maximum?: number;
  items?: { type: 'string' };
};

export type JsonSchema = {
  type: 'object';
  properties: Record<string, JsonProperty | JsonSchema>;
  required?: string[];
  additionalProperties: false;
};

export interface ToolDefinition {
  name: ToolName;
  description: string;
  parameters: JsonSchema;
}

export const TOOL_NAMES = [
  'find', 'get', 'links', 'neighborhood', 'timeline', 'path', 'compare', 'intermediaries',
  'select', 'filter', 'expand', 'combine', 'rank', 'stats',
] as const;
export type ToolName = typeof TOOL_NAMES[number];

const S = { type: 'string' as const };
const TAGS = { type: 'array' as const, items: { type: 'string' as const } };
// Two properties of the same element compared with each other
const COMPARE: JsonSchema = {
  type: 'object',
  properties: { a: S, op: { type: 'string', enum: ['<', '<=', '>', '>=', '=', '!='] }, b: S },
  required: ['a', 'op', 'b'], additionalProperties: false,
};
const B = { type: 'boolean' as const };
const int = (minimum: number, maximum: number) => ({ type: 'integer' as const, minimum, maximum });

/** Parameters of each tool. Order of TOOL_NAMES is the fixed order sent to the model. */
export const TOOL_SCHEMAS: Record<ToolName, JsonSchema> = {
  find: { type: 'object', properties: { query: S, type: S, limit: int(1, 20) }, required: ['query'], additionalProperties: false },
  get: { type: 'object', properties: { id: S }, required: ['id'], additionalProperties: false },
  neighborhood: {
    type: 'object',
    properties: { id: S, depth: int(1, 2), link_label: S, limit: int(1, 30), include_hubs: B },
    required: ['id'], additionalProperties: false,
  },
  timeline: {
    type: 'object',
    properties: { target: S, from: S, to: S, limit: int(1, 50) },
    additionalProperties: false,
  },
  path: { type: 'object', properties: { from: S, to: S, max_length: int(1, 6) }, required: ['from', 'to'], additionalProperties: false },
  compare: { type: 'object', properties: { a: S, b: S }, required: ['a', 'b'], additionalProperties: false },
  links: {
    type: 'object',
    properties: { id: S, link_label: S, props: TAGS, from: S, to: S, limit: int(1, 100) },
    required: ['id'], additionalProperties: false,
  },
  intermediaries: {
    type: 'object',
    properties: { from_set: S, to_set: S, max_length: int(2, 4), limit: int(1, 30) },
    required: ['from_set', 'to_set'], additionalProperties: false,
  },
  select: { type: 'object', properties: { type: S, tags: TAGS, from: S, to: S, where: S, compare: COMPARE }, additionalProperties: false },
  filter: { type: 'object', properties: { set: S, type: S, tags: TAGS, from: S, to: S, where: S, compare: COMPARE }, required: ['set'], additionalProperties: false },
  expand: { type: 'object', properties: { set: S, depth: int(1, 2), link_label: S, include_hubs: B }, required: ['set'], additionalProperties: false },
  combine: {
    type: 'object',
    properties: { set_a: S, set_b: S, op: { type: 'string', enum: ['union', 'intersection', 'difference'] } },
    required: ['set_a', 'set_b', 'op'], additionalProperties: false,
  },
  rank: {
    type: 'object',
    properties: {
      set: S,
      metric: { type: 'string', enum: ['degree', 'betweenness', 'events', 'sources', 'property'] },
      property: S, per_link: B, limit: int(1, 30),
    },
    required: ['set', 'metric'], additionalProperties: false,
  },
  stats: { type: 'object', properties: { set: S, by: S }, required: ['set', 'by'], additionalProperties: false },
};

/**
 * Tool descriptions from prompts/graph-tools.md: one `## name` heading per
 * tool, its description below. A `## where` section documents the query
 * language and is appended to select and filter when ZN can evaluate it.
 * `## conventions` (short ids, labels accepted) is for the system prompt.
 */
export type ToolDescriptions = Partial<Record<string, string>>;

export function parseToolDescriptions(markdown: string): ToolDescriptions {
  const out: ToolDescriptions = {};
  const parts = markdown.split(/^##\s+/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf('\n');
    const name = part.slice(0, nl === -1 ? undefined : nl).trim();
    // DataLake tools (lakeTools.ts) are named lake_…; `datalake` adds to the conventions when there is one
    if (name === 'where' || name === 'conventions' || name === 'datalake' || name.startsWith('lake_') || (TOOL_NAMES as readonly string[]).includes(name)) {
      out[name] = part.slice(nl + 1).trim();
    }
  }
  return out;
}

/**
 * Definitions for the given tools, always in the fixed global order.
 * Without a query engine, `where` is left out of select and filter.
 */
export function toolDefinitions(
  names: Iterable<ToolName>,
  descriptions: ToolDescriptions,
  options: { where: boolean },
): ToolDefinition[] {
  const wanted = new Set(names);
  return TOOL_NAMES.filter((n) => wanted.has(n)).map((name) => {
    let parameters = TOOL_SCHEMAS[name];
    let description = descriptions[name] ?? '';
    if ('where' in parameters.properties) {
      if (options.where) {
        if (descriptions.where) description += '\n\n' + descriptions.where;
      } else {
        const { where: _omit, ...rest } = parameters.properties;
        parameters = { ...parameters, properties: rest };
      }
    }
    return { name, description, parameters };
  });
}

// ─── Execution ─────────────────────────────────────────────

/** ZN's query engine, when the host exposes it (ZN `features.queryEngine`) */
export interface QueryEngine {
  evaluate(text: string, options?: { within?: Iterable<string> }):
    { elementIds: string[]; linkIds: string[] } | { error: { message: string; position?: number } };
}

export interface ToolContext {
  session: ToolSession;
  queryEngine?: QueryEngine | null;
  /** Time limit of one path search, in ms */
  searchTimeoutMs?: number;
}

export type ToolResult = Record<string, unknown>;

const SAMPLE_SIZE = 5;
const MAX_SET_FOR_PATHS = 2000;
const PROP_MAX = 200;
/** Properties shown by get before listing the rest by name */
const MAX_PROPS = 25;

export function haversineKm(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/** A property value read as a date: 2015-03-12, 12/03/2015, 12.03.2015, or a year alone */
function parseDateValue(v: string): number | null {
  const t = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return new Date(+m[1]!, +m[2]! - 1, +m[3]!).getTime();
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(t);
  if (m) return new Date(+m[3]!, +m[2]! - 1, +m[1]!).getTime();
  m = /^(\d{4})$/.exec(t);
  if (m) return new Date(+m[1]!, 0, 1).getTime();
  return null;
}

export class ToolError extends Error {
  readonly code: string;
  readonly extra: Record<string, unknown>;

  constructor(code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

/** Run one tool call. Never throws: errors come back as `{ error, message, … }`. */
export function runTool(name: string, args: unknown, ctx: ToolContext): ToolResult {
  try {
    if (!(TOOL_NAMES as readonly string[]).includes(name)) {
      throw new ToolError('unknown_tool', `Outil inconnu « ${name} ».`, { tools: [...TOOL_NAMES] });
    }
    const ignored: string[] = [];
    const a = validateArgs(name as ToolName, args, ignored);
    const out = IMPL[name as ToolName](a, ctx);
    // Parameters this tool does not take are skipped, and said so
    return ignored.length > 0 && !('error' in out) ? { ...out, ignored } : out;
  } catch (err) {
    if (err instanceof ToolError) return { error: err.code, message: err.message, ...err.extra };
    return { error: 'internal', message: err instanceof Error ? err.message : String(err) };
  }
}

export type Args = Record<string, unknown>;

function validateArgs(name: ToolName, raw: unknown, ignored: string[]): Args {
  return validateAgainst(TOOL_SCHEMAS[name], raw, ignored);
}

/** Arguments checked against a schema: unknown keys moved to `ignored`, types coerced, or a ToolError */
export function validateAgainst(schema: JsonSchema, raw: unknown, ignored: string[]): Args {
  if (raw == null) raw = {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ToolError('invalid_arguments', 'Les arguments doivent être un objet JSON.');
  }
  const args = { ...(raw as Args) };
  for (const key of Object.keys(args)) {
    if (!(key in schema.properties)) {
      ignored.push(key);
      delete args[key];
      continue;
    }
    if (args[key] === null || args[key] === '') delete args[key];
  }
  for (const key of schema.required ?? []) {
    if (args[key] === undefined) throw new ToolError('invalid_arguments', `Paramètre « ${key} » manquant.`);
  }
  for (const [key, spec] of Object.entries(schema.properties)) {
    const v = args[key];
    if (v === undefined) continue;
    if (spec.type === 'object') {
      // An object, or the same written as JSON text (some models do)
      let o: unknown = v;
      if (typeof v === 'string') { try { o = JSON.parse(v); } catch { o = null; } }
      if (!o || typeof o !== 'object' || Array.isArray(o)) throw new ToolError('invalid_arguments', `« ${key} » doit être un objet.`);
      args[key] = o;
    } else if (spec.type === 'integer') {
      const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isInteger(n)) throw new ToolError('invalid_arguments', `« ${key} » doit être un entier.`);
      if (spec.minimum !== undefined && n < spec.minimum) throw new ToolError('invalid_arguments', `« ${key} » vaut au moins ${spec.minimum}.`);
      if (spec.maximum !== undefined && n > spec.maximum) throw new ToolError('invalid_arguments', `« ${key} » vaut au plus ${spec.maximum}.`);
      args[key] = n;
    } else if (spec.type === 'number') {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v.replace(',', '.')) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new ToolError('invalid_arguments', `« ${key} » doit être un nombre.`);
      if (spec.minimum !== undefined && n < spec.minimum) throw new ToolError('invalid_arguments', `« ${key} » vaut au moins ${spec.minimum}.`);
      if (spec.maximum !== undefined && n > spec.maximum) throw new ToolError('invalid_arguments', `« ${key} » vaut au plus ${spec.maximum}.`);
      args[key] = n;
    } else if (spec.type === 'boolean') {
      const b = v === 'true' ? true : v === 'false' ? false : v;
      if (typeof b !== 'boolean') throw new ToolError('invalid_arguments', `« ${key} » vaut true ou false.`);
      args[key] = b;
    } else if (spec.type === 'array') {
      const list = typeof v === 'string' ? [v] : v;
      if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) {
        throw new ToolError('invalid_arguments', `« ${key} » doit être une liste de textes.`);
      }
      args[key] = list;
    } else {
      if (typeof v !== 'string' && typeof v !== 'number') throw new ToolError('invalid_arguments', `« ${key} » doit être un texte.`);
      const s = String(v);
      if (spec.enum && !spec.enum.includes(s)) {
        throw new ToolError('invalid_arguments', `« ${key} » doit valoir ${spec.enum.join(', ')}.`);
      }
      args[key] = s;
    }
  }
  return args;
}

// ─── Shared helpers ────────────────────────────────────────

export function fmtDate(t: number | null): string | undefined {
  if (t == null) return undefined;
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Start (from) or end (to) of a period written YYYY, YYYY-MM or YYYY-MM-DD, local time */
export function parseBound(text: string | undefined, end: boolean, key: string): number | null {
  if (!text) return null;
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(text.trim());
  if (!m) throw new ToolError('invalid_arguments', `« ${key} » : date attendue sous la forme AAAA, AAAA-MM ou AAAA-MM-JJ.`, { example: '2025-03' });
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) - 1 : null;
  const d = m[3] ? Number(m[3]) : null;
  if (!end) return new Date(y, mo ?? 0, d ?? 1).getTime();
  if (d != null) return new Date(y, mo!, d + 1).getTime() - 1;
  if (mo != null) return new Date(y, mo + 1, 1).getTime() - 1;
  return new Date(y + 1, 0, 1).getTime() - 1;
}

function elementShort(ctx: ToolContext, e: IndexedElement): Record<string, unknown> {
  return compact({ id: ctx.session.short('e', e.id), label: ctx.session.label(e.id), type: e.type ?? undefined });
}

/** Drop undefined, empty strings, empty arrays and empty objects */
export function compact<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0) ||
      (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0)) delete o[k];
  }
  return o;
}

function requireElement(ctx: ToolContext, ref: string, param: string): IndexedElement {
  if (/^s\d+$/i.test(String(ref).trim())) {
    throw new ToolError('set_not_element', `« ${ref} » est un ensemble, ce paramètre attend un élément.`, {
      param,
      hint: 'pour relier deux ensembles, utilisez intermediaries ; pour un membre, choisissez-le avec rank',
    });
  }
  const r = ctx.session.resolveElement(ref);
  if ('id' in r) return ctx.session.index.elements.get(r.id)!;
  if (r.error === 'ambiguous') {
    throw new ToolError('ambiguous', `« ${ref} » désigne plusieurs éléments : précisez avec un identifiant.`, {
      param,
      candidates: r.candidates.slice(0, SAMPLE_SIZE).map((id) => elementShort(ctx, ctx.session.index.elements.get(id)!)),
    });
  }
  const suggestions = fuzzyFind(ctx, ctx.session.decodeQuery(ref), null).slice(0, 3);
  throw new ToolError('not_found', `Aucun élément « ${ref} ».`, compact({
    param,
    suggestions: suggestions.map((h) => elementShort(ctx, ctx.session.index.elements.get(h.id)!)),
    hint: suggestions.length === 0 ? 'utilisez find pour chercher par libellé' : undefined,
  }));
}

/** A set id (s3), or a single element reference as a one-element set */
const medianOf = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/** Per index and type: what is usual for the type (computed once) */
const normsCache = new WeakMap<object, Map<string, { degree: number | null; distanceKm: number | null }>>();

/**
 * The usual values of a type, to read one element against its peers: the
 * median number of links, and the median of each element's median distance
 * to its located neighbours. Null below 5 elements measured.
 */
function typeNorms(index: ToolSession['index'], type: string | null | undefined): { degree: number | null; distanceKm: number | null } {
  const key = type ?? '';
  let byType = normsCache.get(index);
  if (!byType) { byType = new Map(); normsCache.set(index, byType); }
  const cached = byType.get(key);
  if (cached) return cached;
  const degrees: number[] = [];
  const distances: number[] = [];
  for (const e of index.elements.values()) {
    if ((e.type ?? '') !== key) continue;
    degrees.push(index.degree(e.id));
    if (!e.geo) continue;
    const ds = [...new Set(index.neighbors(e.id).map((n) => n.other))]
      .map((id) => index.elements.get(id)?.geo)
      .filter((g): g is LatLng => !!g)
      .map((g) => haversineKm(e.geo!, g));
    const m = medianOf(ds);
    if (m != null) distances.push(m);
  }
  const norms = {
    degree: degrees.length >= 5 ? medianOf(degrees) : null,
    distanceKm: distances.length >= 5 ? medianOf(distances) : null,
  };
  byType.set(key, norms);
  return norms;
}

/**
 * What the members of a set have in common, over all their properties:
 * the values several of them share, most shared first.
 */
function sharedValues(ctx: ToolContext, base: { ids: Set<string>; name: string }): ToolResult {
  const index = ctx.session.index;
  const byProp = new Map<string, { name: string; values: Map<string, { shown: string; n: number }> }>();
  for (const id of base.ids) {
    const e = index.elements.get(id);
    if (!e) continue;
    const seen = new Set<string>();
    for (const [k, v] of e.props) {
      const key = normalizeText(k);
      const value = normalizeIdentifier(v) ?? normalizeText(v);
      if (!value || seen.has(`${key}|${value}`)) continue;
      seen.add(`${key}|${value}`);
      const entry = byProp.get(key) ?? { name: k, values: new Map() };
      const cur = entry.values.get(value) ?? { shown: truncateText(v.trim(), 60), n: 0 };
      cur.n++;
      entry.values.set(value, cur);
      byProp.set(key, entry);
    }
  }
  const props = [...byProp.values()]
    .map(({ name, values }) => ({ name, shared: [...values.values()].filter((x) => x.n >= 2).sort((x, y) => y.n - x.n) }))
    .filter((p) => p.shared.length > 0)
    .sort((x, y) => y.shared[0]!.n - x.shared[0]!.n);
  return compact({
    set: base.name,
    by: 'shared',
    size: base.ids.size,
    shared: Object.fromEntries(props.slice(0, 12).map((p) => [p.name, Object.fromEntries(p.shared.slice(0, 5).map((x) => [x.shown, x.n]))])),
    hint: props.length === 0 ? 'aucune valeur de propriété commune à plusieurs membres' : undefined,
  });
}

function requireSet(ctx: ToolContext, ref: string, param: string): { ids: Set<string>; name: string } {
  // A type name where a set is expected: all the elements of that type
  if (!/^s\d+$/i.test(ref.trim()) && !/^e\d+$/i.test(ref.trim()) && knownType(ctx, ref)) {
    const key = normalizeText(ref);
    const ids = new Set([...ctx.session.index.elements.values()].filter((e) => e.type && normalizeText(e.type) === key).map((e) => e.id));
    return { ids, name: ctx.session.addSet(ids, `type=${ref}`).id };
  }
  if (/^s\d+$/i.test(ref.trim())) {
    const set = ctx.session.getSet(ref);
    if (!set) {
      throw new ToolError('unknown_set', `Ensemble « ${ref} » inconnu ou libéré.`, {
        param,
        sets: ctx.session.activeSets().map((s) => s.id),
      });
    }
    return { ids: set.ids, name: set.id };
  }
  const e = requireElement(ctx, ref, param);
  return { ids: new Set([e.id]), name: ctx.session.short('e', e.id) };
}

function byCentrality(ctx: ToolContext, ids: Iterable<string>): IndexedElement[] {
  const index = ctx.session.index;
  return [...ids]
    .map((id) => index.elements.get(id)!)
    .filter(Boolean)
    .sort((a, b) => index.degree(b.id) - index.degree(a.id) || a.label.localeCompare(b.label));
}

function typeCounts(ctx: ToolContext, ids: Iterable<string>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const id of ids) {
    const t = ctx.session.index.elements.get(id)?.type ?? '(sans type)';
    counts[t] = (counts[t] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}

/** What the model receives for a set: size, types, a sample of the most connected */
function describeSet(ctx: ToolContext, set: NamedSet): ToolResult {
  const sample = byCentrality(ctx, set.ids).slice(0, SAMPLE_SIZE).map((e) => elementShort(ctx, e));
  return compact({
    set: set.id,
    size: set.ids.size,
    by_type: typeCounts(ctx, set.ids),
    sample,
    hint: set.ids.size === 0
      ? 'ensemble vide : vérifiez l\'écriture des critères (un critère mal formé donne aussi un ensemble vide) ; ce résultat ne prouve pas une absence'
      : set.ids.size > 50 ? 'utilisez filter, rank ou stats pour réduire' : undefined,
  });
}

/** Markdown notes as one plain line */
function plainText(md: string): string {
  return md
    .replace(/\[\[([^|\]]+?)(?:\\*\|[^\]]*)?\]\]/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ─── Criteria (select / filter) ────────────────────────────

function matchesType(e: IndexedElement, type: string | undefined): boolean {
  return !type || (e.type != null && normalizeText(e.type) === normalizeText(type));
}

function matchesTags(e: IndexedElement, tags: string[] | undefined): boolean {
  if (!tags || tags.length === 0) return true;
  const own = new Set(e.tags.map(normalizeText));
  return tags.every((t) => own.has(normalizeText(t)));
}

/** The element's dates or one of its events falls in [from, to] */
function inPeriod(ctx: ToolContext, e: IndexedElement, from: number | null, to: number | null): boolean {
  if (from == null && to == null) return true;
  const lo = from ?? -Infinity;
  const hi = to ?? Infinity;
  const overlaps = (start: number, end: number | null) => start <= hi && (end ?? start) >= lo;
  if (e.date != null && overlaps(e.date, e.dateEnd)) return true;
  for (const evId of e.eventIds) {
    const ev = ctx.session.index.events.get(evId)!;
    if (overlaps(ev.date, ev.dateEnd)) return true;
  }
  return false;
}

/**
 * ZN reads `type` as element or link: a business type there (`type =
 * "Adhérent"`, from the tool's own wording) is the element's tag.
 */
function typeAsTag(where: string): string {
  return where
    .replace(/(^|[\s(])type(\s*(?:=|!=)\s*)"([^"]*)"/gi, (m, pre: string, op: string, v: string) =>
      (/^(element|link)$/i.test(v) ? m : `${pre}tag${op}"${v}"`))
    .replace(/(^|[\s(])type(\s+IN\s*\()/gi, '$1tag$2');
}

/** Value of an element's property, by name (case and accents ignored) */
function propOf(e: IndexedElement, name: string): string | undefined {
  const key = normalizeText(name);
  return e.props.find(([k]) => normalizeText(k) === key)?.[1];
}

/** Two values compared as dates, else as numbers, else as text (= and != only) */
function compareValues(x: string, y: string, op: string): boolean {
  const dx = parseDateValue(x);
  const dy = parseDateValue(y);
  const nx = Number(x.replace(/\s/g, '').replace(',', '.'));
  const ny = Number(y.replace(/\s/g, '').replace(',', '.'));
  let c: number;
  if (dx != null && dy != null) c = dx - dy;
  else if (x.trim() !== '' && y.trim() !== '' && Number.isFinite(nx) && Number.isFinite(ny)) c = nx - ny;
  else if (op === '=' || op === '!=') c = normalizeText(x) === normalizeText(y) ? 0 : 1;
  else return false;
  switch (op) {
    case '<': return c < 0;
    case '<=': return c <= 0;
    case '>': return c > 0;
    case '>=': return c >= 0;
    case '=': return c === 0;
    default: return c !== 0;
  }
}

function readCompare(raw: unknown): { a: string; op: string; b: string; test: (e: IndexedElement) => boolean } {
  const c = raw as Record<string, unknown>;
  const a = typeof c?.a === 'string' ? c.a : '';
  const b = typeof c?.b === 'string' ? c.b : '';
  const op = typeof c?.op === 'string' ? c.op : '';
  if (!a || !b || !['<', '<=', '>', '>=', '=', '!='].includes(op)) {
    throw new ToolError('invalid_arguments', '« compare » : {"a": "<propriété>", "op": "<", "b": "<propriété>"}, op parmi < <= > >= = !=.',
      { example: { a: 'Date de début', op: '<', b: 'Date de naissance' } });
  }
  // Elements lacking either property are left out
  return {
    a, op, b,
    test: (e) => {
      const x = propOf(e, a);
      const y = propOf(e, b);
      return x != null && y != null && compareValues(x, y, op);
    },
  };
}

function applyCriteria(ctx: ToolContext, pool: Iterable<string>, a: Args): { ids: Set<string>; definition: string[] } {
  const from = parseBound(a.from as string | undefined, false, 'from');
  const to = parseBound(a.to as string | undefined, true, 'to');
  const type = a.type as string | undefined;
  const tags = a.tags as string[] | undefined;
  const definition: string[] = [];
  if (type) definition.push(`type=${type}`);
  if (tags?.length) definition.push(`tags=${tags.join('+')}`);
  if (from != null || to != null) definition.push(`période=${a.from ?? '…'}→${a.to ?? '…'}`);

  let whereIds: Set<string> | null = null;
  if (a.where) {
    if (!ctx.queryEngine) {
      throw new ToolError('where_unavailable', 'Le critère where n\'est pas disponible avec cette version de ZeroNeurone : utilisez type, tags, from et to.');
    }
    const res = ctx.queryEngine.evaluate(typeAsTag(a.where as string));
    if ('error' in res) {
      throw new ToolError('invalid_where', `Requête invalide : ${res.error.message}`, compact({
        position: res.error.position,
        example: 'tag = "personne" AND ville = "Niort"',
      }));
    }
    whereIds = new Set(res.elementIds);
    definition.push(`where=${a.where}`);
  }

  const compare = a.compare ? readCompare(a.compare) : null;
  if (compare) definition.push(`compare=${compare.a} ${compare.op} ${compare.b}`);

  const ids = new Set<string>();
  const index = ctx.session.index;
  for (const id of pool) {
    const e = index.elements.get(id);
    if (!e) continue;
    if (whereIds && !whereIds.has(id)) continue;
    if (compare && !compare.test(e)) continue;
    if (!matchesType(e, type) || !matchesTags(e, tags) || !inPeriod(ctx, e, from, to)) continue;
    ids.add(id);
  }
  if (type && ids.size === 0 && !knownType(ctx, type)) {
    throw new ToolError('unknown_type', `Type « ${type} » absent du dossier.`, { types: Object.keys(typeCounts(ctx, index.elements.keys())).slice(0, 15) });
  }
  return { ids, definition };
}

function knownType(ctx: ToolContext, type: string): boolean {
  const key = normalizeText(type);
  for (const e of ctx.session.index.elements.values()) if (e.type && normalizeText(e.type) === key) return true;
  return false;
}

// ─── Search ────────────────────────────────────────────────

interface Hit { id: string; score: number }

function fuzzyFind(ctx: ToolContext, query: string, type: string | null): Hit[] {
  const index = ctx.session.index;
  const q = normalizeText(query);
  if (!q) return [];
  const scores = new Map<string, number>();
  const bump = (id: string, s: number) => { if (s > (scores.get(id) ?? 0)) scores.set(id, s); };

  for (const id of index.byIdentifier(query)) bump(id, 1);
  const qTokens = q.split(' ');
  for (const [label, ids] of index.labelEntries()) {
    let s = 0;
    if (label === q) s = 1;
    else if (label.includes(q)) s = 0.9 - Math.min(0.2, (label.length - q.length) / 100);
    else if (qTokens.length > 1 && qTokens.every((t) => label.includes(t))) s = 0.8;
    else {
      if (Math.abs(label.length - q.length) <= Math.max(3, q.length / 3)) {
        const sim = levenshteinSimilarity(label, q);
        if (sim >= 0.7) s = sim * 0.85;
      }
      // Word by word: "dupont" finds "Jean Dupond"
      if (s === 0 && q.length >= 4) {
        const words = label.split(' ');
        let total = 0;
        for (const t of qTokens) {
          let best = 0;
          for (const w of words) {
            if (Math.abs(w.length - t.length) > 2) continue;
            const sim = levenshteinSimilarity(w, t);
            if (sim > best) best = sim;
          }
          total += best;
        }
        const avg = total / qTokens.length;
        if (avg >= 0.8) s = avg * 0.75;
      }
    }
    if (s > 0) for (const id of ids) bump(id, s);
  }
  // Property values: names and identifiers written in properties
  if (scores.size < 20 && q.length >= 3) {
    for (const e of index.elements.values()) {
      for (const [, v] of e.props) {
        if (normalizeText(v).includes(q)) { bump(e.id, 0.6); break; }
      }
    }
  }
  return [...scores.entries()]
    .filter(([id]) => !type || matchesType(index.elements.get(id)!, type))
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || index.degree(b.id) - index.degree(a.id));
}

// ─── Implementations ───────────────────────────────────────

function linkFilter(ctx: ToolContext, label: string | undefined): (linkId: string) => boolean {
  if (!label) return () => true;
  const key = ToolSession.linkLabelKey(label);
  return (linkId) => ToolSession.linkLabelKey(ctx.session.index.links.get(linkId)?.label ?? '') === key;
}

/** Generic hubs (index.hubs) are not entered unless asked */
function hubFilter(ctx: ToolContext, includeHubs: boolean): (elementId: string) => boolean {
  const hubs = ctx.session.index.hubs;
  return includeHubs || hubs.size === 0 ? () => true : (id) => !hubs.has(id);
}

const IMPL: Record<ToolName, (a: Args, ctx: ToolContext) => ToolResult> = {
  find(a, ctx) {
    const limit = (a.limit as number | undefined) ?? 5;
    const index = ctx.session.index;
    const query = ctx.session.decodeQuery(a.query as string);
    // A type absent from the dossier would silently filter everything out
    let type = (a.type as string | undefined) ?? null;
    let ignoredType: string | undefined;
    if (type && !knownType(ctx, type)) { ignoredType = type; type = null; }
    // The query may name a property ("IBAN"): the elements carrying it come first
    const property = index.byPropertyName(query);
    const hits = fuzzyFind(ctx, query, type);
    if (property) {
      const seen = new Set(hits.map((h) => h.id));
      const carriers = property.ids
        .filter((id) => !seen.has(id) && (!type || matchesType(index.elements.get(id)!, type)))
        .sort((x, y) => index.degree(y) - index.degree(x))
        .map((id) => ({ id, score: 0.95 }));
      hits.unshift(...carriers);
    }
    const results = hits.slice(0, limit).map((h) => {
      const e = index.elements.get(h.id)!;
      const wanted = property ? [property.name, ...index.salientProperties(e.type)] : index.salientProperties(e.type);
      const distinctive = [...new Set(wanted)]
        .map((k) => e.props.find(([pk]) => normalizeText(pk) === normalizeText(k)))
        .filter((p): p is [string, string] => !!p)
        .slice(0, property ? 3 : 2);
      return compact({
        ...elementShort(ctx, e),
        props: Object.fromEntries(distinctive.map(([k, v]) => [k, truncateText(v, 60)])),
      });
    });
    // More hits than shown: all of them as a set, to count or describe them
    const all = hits.length > limit
      ? ctx.session.addSet(new Set(hits.map((h) => h.id)), `find(${truncateText(a.query as string, 40)})`).id
      : undefined;
    // Count and hint first: read before the list
    return compact({
      total: hits.length,
      shown: results.length,
      set: all,
      property: property ? { name: property.name, elements: property.ids.length } : undefined,
      ignored_type: ignoredType && `type « ${ignoredType} » absent du dossier, recherche faite sur tous les types`,
      hint: hits.length === 0
        ? 'aucun résultat : essayez un autre mot, select avec where, ou get sur un élément précis ; une recherche vide ne prouve pas une absence'
        : all ? `${hits.length} résultats dont ${results.length} affichés : l'ensemble ${all} les contient tous (stats, filter, rank)` : undefined,
      results,
    });
  },

  get(a, ctx) {
    const index = ctx.session.index;
    const e = requireElement(ctx, a.id as string, 'id');

    // ── Properties: all of them, main ones of the type first ──
    const salient = index.salientProperties(e.type);
    const ordered = [...e.props].sort((x, y) => {
      const ix = salient.indexOf(x[0]);
      const iy = salient.indexOf(y[0]);
      return (ix === -1 ? 99 : ix) - (iy === -1 ? 99 : iy);
    });
    const shownProps = ordered.slice(0, MAX_PROPS);
    const props: Record<string, string> = {};
    for (const [k, v] of shownProps) props[k] = props[k] ? `${props[k]} ; ${truncateText(v, 120)}` : truncateText(v, 120);
    const moreProps = [...new Set(ordered.slice(MAX_PROPS).map(([k]) => k))];

    // ── Relations: per link label, the types on the other side, examples, dates ──
    type LabelGroup = { count: number; out: number; types: Map<string, number>; dates: number[] };
    const byLabel = new Map<string, LabelGroup>();
    const linkDates: number[] = [];
    for (const n of index.neighbors(e.id)) {
      const l = index.links.get(n.linkId)!;
      const key = l.label || '(sans libellé)';
      const g: LabelGroup = byLabel.get(key) ?? { count: 0, out: 0, types: new Map(), dates: [] };
      g.count++;
      if (l.from === e.id) g.out++;
      const t = index.elements.get(n.other)?.type ?? '(sans type)';
      g.types.set(t, (g.types.get(t) ?? 0) + 1);
      if (l.date != null) { g.dates.push(l.date); linkDates.push(l.date); }
      byLabel.set(key, g);
    }
    const relations = [...byLabel.entries()].sort((x, y) => y[1].count - x[1].count).slice(0, 8).map(([label, g]) => {
      const others = index.neighbors(e.id)
        .filter((n) => (index.links.get(n.linkId)!.label || '(sans libellé)') === label)
        .map((n) => n.other)
        .sort((x, y) => index.degree(y) - index.degree(x));
      const sorted = [...g.dates].sort((x, y) => x - y);
      return compact({
        label,
        count: g.count,
        // "→": this element is the source ("A soigné par B" read from A)
        direction: g.out === g.count ? '→' : g.out === 0 ? '←' : '↔',
        types: Object.fromEntries([...g.types.entries()].sort((x, y) => y[1] - x[1])),
        sample: [...new Set(others)].slice(0, 3).map((id) => elementShort(ctx, index.elements.get(id)!)),
        dated: sorted.length || undefined,
        period: sorted.length ? `${fmtDate(sorted[0]!)} → ${fmtDate(sorted[sorted.length - 1]!)}` : undefined,
      });
    });

    // ── Geography: its position, and where its neighbours are ──
    const located = [...new Set(index.neighbors(e.id).map((n) => n.other))]
      .map((id) => ({ id, geo: index.elements.get(id)?.geo ?? null }))
      .filter((x): x is { id: string; geo: LatLng } => x.geo != null);
    let geo: Record<string, unknown> | undefined;
    if (e.geo || located.length > 0) {
      geo = { neighbors_located: `${located.length}/${new Set(index.neighbors(e.id).map((n) => n.other)).size}` };
      if (e.geo) {
        geo.position = `${e.geo.lat.toFixed(4)}, ${e.geo.lng.toFixed(4)}`;
        const dist = located.map((x) => ({ id: x.id, km: haversineKm(e.geo!, x.geo) })).sort((x, y) => x.km - y.km);
        if (dist.length > 0) {
          const typical = typeNorms(index, e.type).distanceKm;
          geo.distance_km = compact({
            min: round1(dist[0]!.km),
            median: round1(dist[Math.floor(dist.length / 2)]!.km),
            max: round1(dist[dist.length - 1]!.km),
            // The same median for the other elements of its type, to read it against
            type_median: typical != null ? round1(typical) : undefined,
          });
          geo.nearest = dist.slice(0, 3).map((d) => ({ ...elementShort(ctx, index.elements.get(d.id)!), km: round1(d.km) }));
          if (dist.length > 3) {
            const far = dist[dist.length - 1]!;
            geo.farthest = { ...elementShort(ctx, index.elements.get(far.id)!), km: round1(far.km) };
          }
        }
      } else if (located.length > 0) {
        const lats = located.map((x) => x.geo.lat);
        const lngs = located.map((x) => x.geo.lng);
        geo.neighbors_zone = `${Math.min(...lats).toFixed(2)},${Math.min(...lngs).toFixed(2)} → ${Math.max(...lats).toFixed(2)},${Math.max(...lngs).toFixed(2)}`;
      }
      const evGeo = e.eventIds.map((v) => index.events.get(v)!).filter((v) => v.geo).length;
      if (evGeo > 0) geo.events_located = evGeo;
    }

    // ── Time: its dates, its events, the dates of its links ──
    const events = e.eventIds.map((v) => index.events.get(v)!).sort((x, y) => x.date - y.date);
    const sortedLinks = [...linkDates].sort((x, y) => x - y);
    const byYear: Record<string, number> = {};
    for (const t of sortedLinks) { const y = new Date(t).getFullYear(); byYear[y] = (byYear[y] ?? 0) + 1; }
    const time = compact({
      date: fmtDate(e.date),
      date_end: e.dateEnd != null && fmtDate(e.dateEnd) !== fmtDate(e.date) ? fmtDate(e.dateEnd) : undefined,
      events: events.length > 0 ? compact({
        count: events.length,
        first: fmtDate(events[0]!.date),
        last: fmtDate(events[events.length - 1]!.date),
        sample: events.slice(-3).map((v) => ({ id: ctx.session.short('v', v.id), date: fmtDate(v.date), label: truncateText(v.label, 80) })),
      }) : undefined,
      links_dated: sortedLinks.length > 0 ? {
        count: sortedLinks.length,
        period: `${fmtDate(sortedLinks[0]!)} → ${fmtDate(sortedLinks[sortedLinks.length - 1]!)}`,
        by_year: byYear,
      } : undefined,
    });

    return compact({
      ...elementShort(ctx, e),
      tags: e.tags.filter((t) => t !== e.type),
      props,
      more_props: moreProps.length > 0 ? moreProps : undefined,
      degree: index.degree(e.id),
      degree_type_median: typeNorms(index, e.type).degree ?? undefined,
      relations,
      geo,
      time,
      sources: e.sourceCount || undefined,
      notes: e.notes ? truncateText(plainText(e.notes), PROP_MAX) : undefined,
    });
  },

  neighborhood(a, ctx) {
    const index = ctx.session.index;
    const e = requireElement(ctx, a.id as string, 'id');
    const limit = (a.limit as number | undefined) ?? 10;
    const reached = neighborhood(index, e.id, (a.depth as number | undefined) ?? 1,
      linkFilter(ctx, a.link_label as string | undefined), hubFilter(ctx, a.include_hubs === true));
    reached.sort((x, y) => x.depth - y.depth || index.degree(y.id) - index.degree(x.id));
    const items = reached.slice(0, limit).map((r) => compact({
      ...elementShort(ctx, index.elements.get(r.id)!),
      link: index.links.get(r.viaLink)!.label || '(sans libellé)',
      depth: r.depth > 1 ? r.depth : undefined,
      via: r.depth > 1 ? ctx.session.short('e', r.viaElement) : undefined,
    }));
    return compact({
      of: ctx.session.short('e', e.id),
      items,
      shown: items.length,
      total: reached.length,
      hint: reached.length > limit ? 'utilisez link_label ou expand puis stats pour le reste' : undefined,
    });
  },

  timeline(a, ctx) {
    const index = ctx.session.index;
    const limit = (a.limit as number | undefined) ?? 20;
    const from = parseBound(a.from as string | undefined, false, 'from') ?? -Infinity;
    const to = parseBound(a.to as string | undefined, true, 'to') ?? Infinity;
    const scope = a.target ? requireSet(ctx, a.target as string, 'target').ids : null;
    const events = index.eventsByDate.filter((ev) =>
      ev.date <= to && (ev.dateEnd ?? ev.date) >= from && (!scope || scope.has(ev.elementId)));
    const items = events.slice(0, limit).map((ev) => compact({
      id: ctx.session.short('v', ev.id),
      date: fmtDate(ev.date),
      end: ev.dateEnd != null && fmtDate(ev.dateEnd) !== fmtDate(ev.date) ? fmtDate(ev.dateEnd) : undefined,
      label: truncateText(ev.label, 120),
      element: ctx.session.short('e', ev.elementId),
      element_label: ctx.session.label(ev.elementId),
    }));
    return compact({
      items,
      shown: items.length,
      total: events.length,
      hint: events.length > limit ? 'resserrez from et to pour voir la suite' : events.length === 0 ? 'aucun événement daté dans ce périmètre' : undefined,
    });
  },

  path(a, ctx) {
    const index = ctx.session.index;
    const from = requireElement(ctx, a.from as string, 'from');
    const to = requireElement(ctx, a.to as string, 'to');
    const max = (a.max_length as number | undefined) ?? 4;
    const path = shortestPath(index, from.id, to.id, max, index.hubs);
    if (!path) {
      return { path: null, message: `Aucun chemin de ${max} liens au plus, éléments génériques exclus.` };
    }
    const steps: Record<string, unknown>[] = [];
    for (let i = 0; i < path.length; i += 2) {
      const step: Record<string, unknown> = elementShort(ctx, index.elements.get(path[i]!)!);
      if (i + 1 < path.length) {
        const l = index.links.get(path[i + 1]!)!;
        step.link = l.label || '(sans libellé)';
      }
      steps.push(step);
    }
    return { length: (path.length - 1) / 2, path: steps };
  },

  links(a, ctx) {
    const index = ctx.session.index;
    const e = requireElement(ctx, a.id as string, 'id');
    const limit = (a.limit as number | undefined) ?? 50;
    const from = parseBound(a.from as string | undefined, false, 'from');
    const to = parseBound(a.to as string | undefined, true, 'to');
    const accept = linkFilter(ctx, a.link_label as string | undefined);
    const wanted = ((a.props as string[] | undefined) ?? []).map((k) => [k, normalizeText(k)] as const);
    type Row = { other: string; link: string; date: number | null; dateEnd: number | null; dir: string };
    const rows: Row[] = [];
    for (const n of index.neighbors(e.id)) {
      if (!accept(n.linkId)) continue;
      const l = index.links.get(n.linkId)!;
      if ((from != null || to != null) && (l.date == null || (from != null && (l.dateEnd ?? l.date) < from) || (to != null && l.date > to))) continue;
      rows.push({ other: n.other, link: l.label || '(sans libellé)', date: l.date, dateEnd: l.dateEnd, dir: l.from === e.id ? '→' : '←' });
    }
    rows.sort((x, y) => (x.date ?? Infinity) - (y.date ?? Infinity));
    // Gap in days between a date property of the neighbour and the link's date
    const gaps = new Map<string, number[]>();
    // Distance to each located neighbour, over all the links (not only those shown)
    const kmOf = (other: string): number | null => {
      const g = index.elements.get(other)?.geo;
      return e.geo && g ? haversineKm(e.geo, g) : null;
    };
    const allKm = [...new Set(rows.map((r) => r.other))].map(kmOf).filter((x): x is number => x != null).sort((x, y) => x - y);
    const items = rows.slice(0, limit).map((r) => {
      const o = index.elements.get(r.other)!;
      const km = kmOf(r.other);
      const props: Record<string, string> = {};
      const gap: Record<string, number> = {};
      for (const [, key] of wanted) {
        const hit = o.props.find(([k]) => normalizeText(k) === key);
        if (!hit) continue;
        props[hit[0]] = truncateText(hit[1], 60);
        const d = parseDateValue(hit[1]);
        if (d != null && r.date != null) {
          const days = Math.round((r.date - d) / 86_400_000);
          gap[hit[0]] = days;
          const list = gaps.get(hit[0]) ?? [];
          list.push(days);
          gaps.set(hit[0], list);
        }
      }
      return compact({
        ...elementShort(ctx, o),
        link: `${r.link} ${r.dir}`,
        date: fmtDate(r.date),
        date_end: r.dateEnd != null && fmtDate(r.dateEnd) !== fmtDate(r.date) ? fmtDate(r.dateEnd) : undefined,
        props,
        km: km != null ? round1(km) : undefined,
        days_since: Object.keys(gap).length > 0 ? gap : undefined,
      });
    });
    // Over all listed links: how the gaps spread (link date minus property date)
    const gapSummary: Record<string, unknown> = {};
    for (const [k, list] of gaps) {
      const s2 = [...list].sort((x, y) => x - y);
      gapSummary[k] = {
        count: s2.length,
        min: s2[0], median: s2[Math.floor(s2.length / 2)], max: s2[s2.length - 1],
        under_30_days: s2.filter((d) => d >= 0 && d <= 30).length,
        negative: s2.filter((d) => d < 0).length || undefined,
      };
    }
    return compact({
      of: ctx.session.short('e', e.id),
      items,
      shown: items.length,
      total: rows.length,
      distance_km: allKm.length > 0 ? {
        located: allKm.length,
        min: round1(allKm[0]!),
        median: round1(allKm[Math.floor(allKm.length / 2)]!),
        max: round1(allKm[allKm.length - 1]!),
      } : undefined,
      days_since_summary: Object.keys(gapSummary).length > 0 ? gapSummary : undefined,
      note: Object.keys(gapSummary).length > 0 ? 'days_since = date du lien moins date de la propriété, en jours' : undefined,
      hint: rows.length > limit ? 'filtrez par link_label, from ou to pour voir le reste' : undefined,
    });
  },

  compare(a, ctx) {
    const index = ctx.session.index;
    const ea = requireElement(ctx, a.a as string, 'a');
    const eb = requireElement(ctx, a.b as string, 'b');
    if (ea.id === eb.id) throw new ToolError('invalid_arguments', 'a et b désignent le même élément.');
    // Properties: same value (normalized), or different values for a property both have
    const pa = new Map(ea.props.map(([k, v]) => [normalizeText(k), [k, v] as const]));
    const same: Record<string, string> = {};
    const different: Record<string, [string, string]> = {};
    for (const [k, v] of eb.props) {
      const other = pa.get(normalizeText(k));
      if (!other) continue;
      if (normalizeText(other[1]) === normalizeText(v)) same[other[0]] = truncateText(v, 80);
      else different[other[0]] = [truncateText(other[1], 60), truncateText(v, 60)];
    }
    // Properties only one of the two has (an IBAN, a second address…)
    const keysB = new Set(eb.props.map(([k]) => normalizeText(k)));
    const onlyA = [...new Set(ea.props.filter(([k]) => !keysB.has(normalizeText(k))).map(([k]) => k))];
    const onlyB = [...new Set(eb.props.filter(([k]) => !pa.has(normalizeText(k))).map(([k]) => k))];
    const tagsB = new Set(eb.tags.map(normalizeText));
    const commonTags = ea.tags.filter((t) => tagsB.has(normalizeText(t)));
    // Direct links and shared neighbours, with the links on each side
    const direct: string[] = [];
    const nb = new Map<string, string>();
    for (const n of index.neighbors(eb.id)) nb.set(n.other, n.linkId);
    const shared: { id: string; la: string; lb: string }[] = [];
    for (const n of index.neighbors(ea.id)) {
      if (n.other === eb.id) direct.push(index.links.get(n.linkId)!.label || '(sans libellé)');
      const lb = nb.get(n.other);
      if (lb && n.other !== eb.id) shared.push({ id: n.other, la: n.linkId, lb });
    }
    const uniq = [...new Map(shared.map((x) => [x.id, x])).values()]
      .sort((x, y) => index.degree(y.id) - index.degree(x.id));
    const sharedTypes: Record<string, number> = {};
    for (const x of uniq) {
      const t = index.elements.get(x.id)!.type ?? '(sans type)';
      sharedTypes[t] = (sharedTypes[t] ?? 0) + 1;
    }
    return compact({
      a: elementShort(ctx, ea),
      b: elementShort(ctx, eb),
      same_props: same,
      different_props: different,
      only_a_props: onlyA,
      only_b_props: onlyB,
      common_tags: commonTags,
      direct_links: direct,
      shared_neighbors: uniq.length,
      // The shared neighbours as a set, for stats, filter or rank
      shared_set: uniq.length > 0
        ? ctx.session.addSet(new Set(uniq.map((x) => x.id)), `voisins communs(${ea.label}, ${eb.label})`).id
        : undefined,
      shared_by_type: sharedTypes,
      shared_sample: uniq.slice(0, 5).map((x) => ({
        ...elementShort(ctx, index.elements.get(x.id)!),
        links: [index.links.get(x.la)!.label || '(sans libellé)', index.links.get(x.lb)!.label || '(sans libellé)'],
      })),
    });
  },

  intermediaries(a, ctx) {
    const index = ctx.session.index;
    const A = requireSet(ctx, a.from_set as string, 'from_set');
    const B = requireSet(ctx, a.to_set as string, 'to_set');
    for (const [s, p] of [[A, 'from_set'], [B, 'to_set']] as const) {
      if (s.ids.size > MAX_SET_FOR_PATHS) {
        throw new ToolError('set_too_large', `${s.name} compte ${s.ids.size} éléments, ${MAX_SET_FOR_PATHS} au plus : réduisez-le avec filter ou rank.`, { param: p });
      }
    }
    const limit = (a.limit as number | undefined) ?? 10;
    const max = (a.max_length as number | undefined) ?? 3;
    const res = intermediaries(index, A.ids, B.ids, max, index.hubs, ctx.searchTimeoutMs ?? 3000);
    if (res.timedOut) {
      return { error: 'timeout', message: 'Recherche trop longue : réduisez les ensembles ou max_length.' };
    }
    // For an element linked directly to both sets, the links it carries:
    // the model reads "soigné par → X" instead of guessing the relation
    const linkTo = (id: string, set: ReadonlySet<string>): string | undefined => {
      for (const n of index.neighbors(id)) {
        if (!set.has(n.other)) continue;
        const l = index.links.get(n.linkId)!;
        const arrow = l.from === id ? '→' : '←';
        return `${l.label || '(sans libellé)'} ${arrow} ${ctx.session.label(n.other)}`;
      }
      return undefined;
    };
    const items = res.items.slice(0, limit).map((it) => compact({
      ...elementShort(ctx, index.elements.get(it.id)!),
      paths: it.paths,
      length: it.length,
      links: it.length === 2 ? [linkTo(it.id, A.ids), linkTo(it.id, B.ids)].filter(Boolean) as string[] : undefined,
    }));
    return compact({
      items,
      shown: items.length,
      total: res.items.length,
      direct_links: res.direct || undefined,
      note: 'comptes sur les plus courts chemins passant par chaque élément, éléments génériques exclus',
    });
  },

  select(a, ctx) {
    const { ids, definition } = applyCriteria(ctx, ctx.session.index.elements.keys(), a);
    if (definition.length === 0) {
      throw new ToolError('invalid_arguments', 'Donnez au moins un critère : type, tags, from, to, where ou compare.');
    }
    return describeSet(ctx, ctx.session.addSet(ids, `select(${definition.join(', ')})`));
  },

  filter(a, ctx) {
    const base = requireSet(ctx, a.set as string, 'set');
    const { ids, definition } = applyCriteria(ctx, base.ids, a);
    if (definition.length === 0) {
      throw new ToolError('invalid_arguments', 'Donnez au moins un critère : type, tags, from, to, where ou compare.');
    }
    return describeSet(ctx, ctx.session.addSet(ids, `filter(${base.name}, ${definition.join(', ')})`));
  },

  expand(a, ctx) {
    const index = ctx.session.index;
    const base = requireSet(ctx, a.set as string, 'set');
    const depth = (a.depth as number | undefined) ?? 1;
    const accept = linkFilter(ctx, a.link_label as string | undefined);
    const enter = hubFilter(ctx, a.include_hubs === true);
    const ids = new Set(base.ids);
    for (const id of base.ids) for (const r of neighborhood(index, id, depth, accept, enter)) ids.add(r.id);
    const label = a.link_label ? `, ${a.link_label}` : '';
    return describeSet(ctx, ctx.session.addSet(ids, `expand(${base.name}, ${depth}${label})`));
  },

  combine(a, ctx) {
    const A = requireSet(ctx, a.set_a as string, 'set_a');
    const B = requireSet(ctx, a.set_b as string, 'set_b');
    const op = a.op as 'union' | 'intersection' | 'difference';
    const ids = new Set<string>();
    if (op === 'union') { for (const id of A.ids) ids.add(id); for (const id of B.ids) ids.add(id); }
    else if (op === 'intersection') { for (const id of A.ids) if (B.ids.has(id)) ids.add(id); }
    else { for (const id of A.ids) if (!B.ids.has(id)) ids.add(id); }
    return describeSet(ctx, ctx.session.addSet(ids, `combine(${A.name}, ${B.name}, ${op})`));
  },

  rank(a, ctx) {
    const index = ctx.session.index;
    const base = requireSet(ctx, a.set as string, 'set');
    const metric = a.metric as 'degree' | 'betweenness' | 'events' | 'sources' | 'property';
    if (metric === 'betweenness' && !index.betweenness) {
      throw new ToolError('metric_unavailable', 'Intermédiarité non calculée pour ce dossier : utilisez degree.');
    }
    const propName = typeof a.property === 'string' ? a.property : '';
    if (metric === 'property' && !propName) {
      throw new ToolError('invalid_arguments', '« property » : nom de la propriété numérique à classer.', { example: { set: 's1', metric: 'property', property: 'Montant', per_link: true } });
    }
    const perLink = a.per_link === true;
    // A numeric property; elements without a number for it are left out
    const numberOf = (e: IndexedElement): number | null => {
      const raw = propOf(e, propName);
      if (raw == null) return null;
      const n = Number(raw.replace(/\s/g, '').replace(',', '.'));
      return Number.isFinite(n) ? n : null;
    };
    const value = (e: IndexedElement): number | null => {
      const v = metric === 'degree' ? index.degree(e.id)
        : metric === 'betweenness' ? index.betweenness!.get(e.id) ?? 0
          : metric === 'events' ? e.eventIds.length
            : metric === 'sources' ? e.sourceCount
              : numberOf(e);
      if (v == null) return null;
      if (!perLink) return v;
      const links = index.degree(e.id);
      return links > 0 ? v / links : null;
    };
    const limit = (a.limit as number | undefined) ?? 10;
    const scored = [...base.ids]
      .map((id) => index.elements.get(id)!)
      .filter(Boolean)
      .map((e) => ({ e, v: value(e) }))
      .filter((x): x is { e: IndexedElement; v: number } => x.v != null);
    if (scored.length === 0) {
      if (metric !== 'property') throw new ToolError('no_values', `Aucune valeur à classer dans ${base.name}.`);
      // The quantities the set does have, to pick from: numbers, not
      // identifiers written in digits (phone, registration number)
      const values = new Map<string, string[]>();
      for (const id of base.ids) {
        for (const [k, v] of index.elements.get(id)?.props ?? []) values.set(k, [...(values.get(k) ?? []), v.trim()]);
      }
      const quantities = [...values.entries()].filter(([, vs]) => {
        const ns = vs.map((v) => (/^0\d/.test(v) || (/[-/]/.test(v) && parseDateValue(v) != null) ? NaN : Number(v.replace(/\s/g, '').replace(',', '.'))));
        if (!ns.every(Number.isFinite)) return false;
        return !(new Set(ns).size === ns.length && ns.length > 1 && ns.every((n) => n > 1e6));
      }).sort((x, y) => y[1].length - x[1].length).map(([k]) => k);
      throw new ToolError('no_values', `Aucun élément de ${base.name} n'a de valeur numérique pour « ${propName} ». Pour compter des valeurs partagées (texte, identifiant), utilisez stats.`, {
        numeric_properties: quantities.slice(0, 10),
      });
    }
    // The median of the set, so a value can be read against its peers
    const sorted = scored.map((x) => x.v).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const r3 = (x: number) => Math.round(x * 1000) / 1000;
    const ranked = scored
      .sort((x, y) => y.v - x.v || x.e.label.localeCompare(y.e.label))
      .slice(0, limit);
    return compact({
      set: base.name,
      metric: metric === 'property' ? `${propName}${perLink ? ' par lien' : ''}` : `${metric}${perLink ? ' par lien' : ''}`,
      ranked: scored.length,
      median: r3(median),
      items: ranked.map(({ e, v }) => compact({
        ...elementShort(ctx, e),
        value: r3(v),
        links: perLink ? index.degree(e.id) : undefined,
      })),
    });
  },

  stats(a, ctx) {
    const index = ctx.session.index;
    const base = requireSet(ctx, a.set as string, 'set');
    const by = (a.by as string).trim();
    if (normalizeText(by) === 'shared') return sharedValues(ctx, base);
    const counts = new Map<string, number>();
    const add = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
    const byKey = normalizeText(by);
    for (const id of base.ids) {
      const e = index.elements.get(id);
      if (!e) continue;
      if (byKey === 'type') add(e.type ?? '(sans type)');
      else if (byKey === 'tag') for (const t of e.tags) add(t);
      else if (byKey === 'year' || byKey === 'month') {
        const dates = e.eventIds.map((v) => index.events.get(v)!.date);
        if (e.date != null) dates.push(e.date);
        const keys = new Set(dates.map((t) => (fmtDate(t) ?? '').slice(0, byKey === 'year' ? 4 : 7)));
        if (keys.size === 0) add('(sans date)');
        for (const k of keys) add(k);
      } else if (byKey.startsWith('property ')) {
        const prop = byKey.slice('property '.length);
        const hit = e.props.find(([k]) => normalizeText(k) === prop);
        add(hit ? truncateText(hit[1].trim(), 60) : '(non renseigné)');
      } else {
        throw new ToolError('invalid_arguments', '« by » vaut type, tag, year, month, property:<nom> ou shared.', { example: 'property:ville' });
      }
    }
    const sorted = [...counts.entries()].sort((x, y) =>
      (byKey === 'year' || byKey === 'month') ? x[0].localeCompare(y[0]) : y[1] - x[1] || x[0].localeCompare(y[0]));
    const top = sorted.slice(0, 15);
    const rest = sorted.slice(15).reduce((s, [, n]) => s + n, 0);
    return compact({
      set: base.name,
      by,
      size: base.ids.size,
      counts: Object.fromEntries(top),
      others: rest || undefined,
    });
  },
};
