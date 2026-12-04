// ─── Same entities between dossiers ─────────────────────────
//
// Generic, whatever the kind of dossier (portfolio, phishing case, OSINT
// profile): no list of keys to configure.
//
// Identifiers. A value identifies when it has a recognisable format (e-mail,
// URL, domain, IP address, IBAN, crypto wallet, a number of 8 digits or more
// such as a phone, SIREN or RPPS), or when it is the value of a key whose
// values are nearly all different within a dossier (a member number), or
// whose name says it is one (address, phone...). An element's own name
// counts as well: in many dossiers the e-mail or the IP is an element, not a
// property. Dates, numbers, booleans, choices, long texts and fillers ("N/A",
// "0000 0000") never identify, nor does a value held by more than 5 % of a
// dossier (a default). A value shared by many elements stays: a mule IBAN
// used by 60 members is a strong signal.
//
// Same entity. Two elements of similar names (order of words, "@" and legal
// forms aside) are the same entity on both sides when:
// - their names are the same identifier (the same e-mail element);
// - they, or their neighbours, share an identifier (an account holding as a
//   property the wallet that is an element next to the other one);
//   Then they are the same entity "probable".
// - their neighbours are already probable same entities: one is enough for
//   the same name, two for a close one. Then they are only "possible": two
//   namesakes may work in the same small company. Neighbours linked to many
//   elements (a clinic, a provider) do not count at all.
// Otherwise two elements of the same name are possible namesakes.

import type { DossierData } from './crossContextBuilder.ts';

/** Accents, case and spaces folded */
export const fold = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Key names that say "identifier", in the languages of the interface (folded, whole words)
const KNOWN_KEY_WORDS = new Set([
  'phone', 'telephone', 'tel', 'mobile', 'portable', 'telefono', 'telefon', 'telefone', 'telefoon',
  'email', 'mail', 'courriel', 'siren', 'siret', 'iban', 'bic', 'swift',
  'address', 'adresse', 'direccion', 'indirizzo', 'adres', 'endereco', 'adreca', 'helbidea',
  'registration', 'immatriculation', 'plaque', 'kennzeichen', 'matricula', 'targa',
  'passport', 'passeport', 'pasaporte', 'passaporto', 'reisepass', 'paszport',
  'website', 'url', 'site', 'ip', 'domain', 'domaine', 'wallet', 'portefeuille',
  'pseudo', 'username', 'handle', 'login', 'identifiant',
]);

// Legal forms left out when names are compared ("Kestrel Digital SAS" = "KESTREL DIGITAL")
const LEGAL_FORMS = new Set([
  'sa', 'sas', 'sasu', 'sarl', 'eurl', 'sci', 'snc', 'scop', 'ltd', 'llc', 'llp', 'inc', 'corp', 'plc',
  'gmbh', 'ag', 'kg', 'ug', 'srl', 'spa', 'sl', 'slu', 'bv', 'nv', 'oy', 'ab', 'sp', 'zoo', 'lda', 'tov',
]);

const NON_IDENTIFYING_TYPES = new Set(['date', 'datetime', 'number', 'boolean', 'choice', 'geo', 'country']);
const MAX_VALUE_LENGTH = 120;
/** Below this many values in a dossier, how different they are says nothing */
const MIN_VALUES_FOR_RATIO = 20;
const DISTINCT_RATIO = 0.9;

/** A value held by more elements of a dossier than this, and than this share of it, is a default */
const MAX_HOLDERS = 25;
const MAX_HOLDERS_SHARE = 0.05;

// Values written when nothing is known (folded), in the languages of the interface
const FILLERS = new Set([
  'n/a', 'na', 'n.a.', 'nc', 'n.c.', 'nd', 'n.d.', 'none', 'null', 'unknown', 'inconnu', 'inconnue',
  'aucun', 'aucune', 'non renseigne', 'non communique', 'desconocido', 'sconosciuto', 'unbekannt',
  'onbekend', 'desconhecido', 'nieznany', 'ezezaguna', 'desconegut', '-', '--', '?', 'xxx', 'tbd', 'todo',
]);

/** A filler ("N/A", "inconnu") or a number of a single repeated digit ("0000 0000") */
function isFiller(norm: string): boolean {
  if (norm.startsWith('num:')) return /^(\d)\1*$/.test(norm.slice(4));
  if (norm.startsWith('k:')) return FILLERS.has(norm.slice(norm.indexOf(':', 2) + 1));
  return false;
}

// Generic top-level domains (country codes: any two letters). Without a list,
// "julien.martin" would be a domain.
const TLDS = new Set([
  'com', 'net', 'org', 'info', 'biz', 'pro', 'name', 'mobi', 'io', 'app', 'dev', 'xyz', 'online', 'site', 'shop',
  'store', 'tech', 'cloud', 'live', 'club', 'top', 'icu', 'vip', 'win', 'link', 'click', 'space', 'website', 'email',
  'blog', 'news', 'media', 'agency', 'digital', 'services', 'solutions', 'support', 'help', 'bank', 'finance',
  'money', 'pay', 'secure', 'login', 'onion', 'gov', 'edu', 'int', 'mil', 'eus', 'cat', 'bzh', 'paris', 'test',
]);

const looksLikeDate = (s: string) => /^\d{4}-\d{1,2}-\d{1,2}|^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(s);

/** The value in a recognisable format, normalized ("iban:FR76..."), or null */
export function formatted(raw: string): string | null {
  const s = raw.trim();
  if (/\s/.test(s) && !/^[+\d\s.()/-]+$/.test(s) && !/^[A-Z]{2}\d{2}[A-Z0-9 ]+$/i.test(s)) return null;
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(s)) return `email:${s.toLowerCase()}`;
  if (/^https?:\/\/\S+$/i.test(s)) return `url:${s.toLowerCase().replace(/\/+$/, '')}`;
  if (/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(s)) return `ip:${s}`;
  if (/^[0-9a-f]{0,4}(:[0-9a-f]{0,4}){2,7}$/i.test(s) && /[0-9a-f]{2}/i.test(s)) return `ip:${s.toLowerCase()}`;
  if (/^0x[0-9a-f]{40}$/i.test(s)) return `wallet:${s.toLowerCase()}`;
  if (/^(bc1|tb1)[02-9ac-hj-np-z]{25,87}$/i.test(s) || /^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(s)) return `wallet:${s.toLowerCase()}`;
  const domain = s.match(/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,24})$/i);
  if (domain && (domain[1]!.length === 2 || TLDS.has(domain[1]!.toLowerCase()))) return `domain:${s.toLowerCase()}`;
  const compact = s.replace(/[\s.-]/g, '').toUpperCase();
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return `iban:${compact}`;
  if (!looksLikeDate(s) && /^\+?[\d\s.()/-]+$/.test(s)) {
    const digits = s.replace(/\D/g, '');
    if (digits.length >= 8 && digits.length <= 16) return `num:${digits}`;
  }
  return null;
}

/**
 * A name as compared between dossiers: an identifier as itself, otherwise
 * folded words in order, without "@" and legal forms ("DUBOIS Marc" and
 * "Marc Dubois", "@kestrel_33" and "kestrel_33").
 */
export function nameKey(label: string): string {
  const f = fold(label).replace(/^@+/, '');
  if (formatted(label)) return f;
  const words = f.split(/[^\p{L}\p{N}_]+/u).filter((w) => w && !LEGAL_FORMS.has(w));
  return (words.length > 0 ? words : [f]).sort().join(' ');
}

export interface IdentifierValue {
  /** Key and value as written on the first element seen (the tag for an element's name) */
  key: string;
  value: string;
  /** Elements holding it, per dossier */
  holders: Map<string, string[]>;
}

export interface IdentityIndex {
  /** Normalized value → holders, only for values found in 2 dossiers or more */
  shared: Map<string, IdentifierValue>;
  /** Element id → its shared identifier values (normalized), from its properties or its name */
  valuesOf: Map<string, Set<string>>;
  /** Element id → the shared identifier its name is, if it is one */
  nameValue: Map<string, string>;
}

interface Candidate { el: string; key: string; raw: string; norm: string; isName: boolean }

export function buildIdentityIndex(dossiers: DossierData[]): IdentityIndex {
  // Per folded key: per dossier, how many values and how many distinct
  const stats = new Map<string, Map<string, { n: number; distinct: Set<string> }>>();
  const perDossier = new Map<string, Candidate[]>();

  for (const inv of dossiers) {
    const list: Candidate[] = [];
    for (const el of inv.elements) {
      if (el.isGroup || el.isAnnotation) continue;
      const own = formatted(el.label);
      if (own) list.push({ el: el.id, key: el.tags[0] ?? el.label, raw: el.label, norm: own, isName: true });
      for (const p of el.properties ?? []) {
        if (p.value == null || p.value instanceof Date || typeof p.value !== 'string') continue;
        if (p.type && NON_IDENTIFYING_TYPES.has(p.type)) continue;
        const raw = p.value.trim();
        if (raw.length < 3 || raw.length > MAX_VALUE_LENGTH || looksLikeDate(raw)) continue;
        const fkey = fold(p.key);
        const fmt = formatted(raw);
        const norm = fmt ?? `k:${fkey}:${fold(raw)}`;
        list.push({ el: el.id, key: p.key, raw, norm, isName: false });
        if (!fmt) {
          const byDossier = stats.get(fkey) ?? new Map();
          const s = byDossier.get(inv.dossier.id) ?? { n: 0, distinct: new Set<string>() };
          s.n++;
          s.distinct.add(norm);
          byDossier.set(inv.dossier.id, s);
          stats.set(fkey, byDossier);
        }
      }
    }
    perDossier.set(inv.dossier.id, list);
  }

  // Keys that identify: named so, or nearly all different in some dossier
  const identifying = new Set<string>();
  for (const [fkey, byDossier] of stats) {
    const named = fkey.split(/[^a-z0-9]+/).some((w) => KNOWN_KEY_WORDS.has(w));
    const distinct = [...byDossier.values()].some((s) => s.n >= MIN_VALUES_FOR_RATIO && s.distinct.size / s.n >= DISTINCT_RATIO);
    if (named || distinct) identifying.add(fkey);
  }

  const all = new Map<string, IdentifierValue>();
  const names = new Map<string, string>();
  for (const inv of dossiers) {
    for (const c of perDossier.get(inv.dossier.id) ?? []) {
      if (c.norm.startsWith('k:') && !identifying.has(fold(c.key))) continue;
      const v = all.get(c.norm) ?? { key: c.key, value: c.raw, holders: new Map<string, string[]>() };
      const h = v.holders.get(inv.dossier.id) ?? [];
      if (!h.includes(c.el)) h.push(c.el);
      v.holders.set(inv.dossier.id, h);
      all.set(c.norm, v);
      if (c.isName) names.set(c.el, c.norm);
    }
  }

  // Present in 2 dossiers or more, and not a filler or a default
  const size = new Map(dossiers.map((d) => [d.dossier.id, d.elements.length]));
  const shared = new Map<string, IdentifierValue>();
  const valuesOf = new Map<string, Set<string>>();
  for (const [norm, v] of all) {
    if (v.holders.size < 2 || isFiller(norm)) continue;
    const rare = [...v.holders].every(([id, h]) => h.length <= Math.max(MAX_HOLDERS, MAX_HOLDERS_SHARE * (size.get(id) ?? 0)));
    if (!rare) continue;
    shared.set(norm, v);
    for (const h of v.holders.values()) {
      for (const el of h) {
        const set = valuesOf.get(el) ?? new Set<string>();
        set.add(norm);
        valuesOf.set(el, set);
      }
    }
  }
  const nameValue = new Map([...names].filter(([, norm]) => shared.has(norm)));
  return { shared, valuesOf, nameValue };
}

// ─── Same entities ──────────────────────────────────────────

export interface Side { dossierId: string; elementId: string }
export interface NamePair { a: Side; b: Side; similarity: number }

export interface SameEntity {
  a: Side;
  b: Side;
  /**
   * probable: an identifier shows it (the element's or a neighbour's);
   * possible: only a neighbour already the same entity suggests it
   */
  level: 'probable' | 'possible';
  /** What shows it: identifier keys ("IBAN"), or "lien avec X" for a neighbour already the same entity */
  reasons: string[];
}

const pairKey = (a: string, b: string) => `${a}|${b}`;
/**
 * A neighbour confirms only when few elements share it: linked to more than
 * MIN_HUB elements and than this share of its dossier, two namesakes may
 * both be linked to it by chance (two patients of the same clinic).
 */
const HUB_SHARE = 0.002;
const MIN_HUB = 10;

interface Graph {
  label: Map<string, string>;
  neighbours: Map<string, Set<string>>;
  /** Degree from which an element of the dossier is a hub */
  hub: Map<string, number>;
  dossierOf: Map<string, string>;
}

function buildGraph(dossiers: DossierData[]): Graph {
  const g: Graph = { label: new Map(), neighbours: new Map(), hub: new Map(), dossierOf: new Map() };
  for (const d of dossiers) {
    g.hub.set(d.dossier.id, Math.max(MIN_HUB, HUB_SHARE * d.elements.length));
    for (const e of d.elements) {
      g.label.set(e.id, e.label);
      g.dossierOf.set(e.id, d.dossier.id);
    }
    for (const l of d.links) {
      if (!g.neighbours.has(l.fromId)) g.neighbours.set(l.fromId, new Set());
      if (!g.neighbours.has(l.toId)) g.neighbours.set(l.toId, new Set());
      g.neighbours.get(l.fromId)!.add(l.toId);
      g.neighbours.get(l.toId)!.add(l.fromId);
    }
  }
  return g;
}

const isHub = (g: Graph, id: string) => (g.neighbours.get(id)?.size ?? 0) > (g.hub.get(g.dossierOf.get(id) ?? '') ?? MIN_HUB);

/** Identifier values of an element and of its non-hub neighbours whose name is one, with their key */
function contextValues(g: Graph, index: IdentityIndex, id: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of index.valuesOf.get(id) ?? []) out.set(v, index.shared.get(v)!.key);
  for (const n of g.neighbours.get(id) ?? []) {
    const v = index.nameValue.get(n);
    if (v && !isHub(g, n)) out.set(v, index.shared.get(v)!.key);
  }
  return out;
}

/**
 * Which name pairs are the same entity on both sides, how sure, and why:
 * the same identifier or a shared one (own or of neighbours) is probable,
 * a neighbour already a probable same entity only possible.
 */
export function resolveSameEntities(dossiers: DossierData[], pairs: NamePair[], index: IdentityIndex): Map<string, SameEntity> {
  const g = buildGraph(dossiers);
  const same = new Map<string, SameEntity>();
  const pending: NamePair[] = [];

  for (const p of pairs) {
    const k = pairKey(p.a.elementId, p.b.elementId);
    const va = index.nameValue.get(p.a.elementId);
    if (va && va === index.nameValue.get(p.b.elementId)) {
      same.set(k, { a: p.a, b: p.b, level: 'probable', reasons: [index.shared.get(va)!.key] });
      continue;
    }
    const ca = contextValues(g, index, p.a.elementId);
    const cb = contextValues(g, index, p.b.elementId);
    const keys = new Set<string>();
    for (const [v, key] of ca) if (cb.has(v)) keys.add(key);
    if (keys.size > 0) same.set(k, { a: p.a, b: p.b, level: 'probable', reasons: [...keys] });
    else pending.push(p);
  }

  // Through neighbours: only possible, and only from probable pairs, so
  // that one doubt does not lean on another
  const probable = new Set(same.keys());
  for (const p of pending) {
    const via = new Set<string>();
    for (const x of g.neighbours.get(p.a.elementId) ?? []) {
      if (isHub(g, x)) continue;
      for (const y of g.neighbours.get(p.b.elementId) ?? []) {
        if (!isHub(g, y) && probable.has(pairKey(x, y))) via.add(g.label.get(x) ?? '');
      }
    }
    if (via.size >= (p.similarity === 1 ? 1 : 2)) {
      same.set(pairKey(p.a.elementId, p.b.elementId), { a: p.a, b: p.b, level: 'possible', reasons: [...via].map((l) => `lien avec ${l}`) });
    }
  }
  return same;
}

// ─── Common neighbours across dossiers ──────────────────────

export interface SharedNeighboursSignal {
  a: { dossierId: string; elementId: string; label: string; degree: number };
  b: { dossierId: string; elementId: string; label: string; degree: number };
  /** Labels of the same entities linked to a and to b */
  common: string[];
  /** What makes those entities the same on both sides */
  keys: string[];
}

const MIN_COMMON = 3;
/** Neighbour pairs crossed for one common entity, at most */
const MAX_CROSSED = 10_000;
const MAX_SIGNALS = 10;

/**
 * Pairs of elements, one per dossier, linked to several of the same
 * entities. Pairs that are themselves the same entity are left out: already
 * reported as such.
 */
export function sharedNeighbours(dossiers: DossierData[], same: Map<string, SameEntity>): SharedNeighboursSignal[] {
  const g = buildGraph(dossiers);
  const acc = new Map<string, { x: string; y: string; dx: string; dy: string; common: Set<string>; keys: Set<string> }>();
  for (const p of same.values()) {
    // A signal stands on probable entities only
    if (p.level !== 'probable') continue;
    const nx = g.neighbours.get(p.a.elementId);
    const ny = g.neighbours.get(p.b.elementId);
    // An entity linked to hundreds of elements on each side (a hospital)
    // says nothing about any pair of them, and would cost a lot to cross
    if (!nx || !ny || nx.size * ny.size > MAX_CROSSED) continue;
    for (const x of nx) {
      for (const y of ny) {
        const k = pairKey(x, y);
        if (same.has(k) || nameKey(g.label.get(x) ?? '') === nameKey(g.label.get(y) ?? '')) continue;
        const s = acc.get(k) ?? { x, y, dx: p.a.dossierId, dy: p.b.dossierId, common: new Set(), keys: new Set() };
        s.common.add(g.label.get(p.a.elementId) ?? '');
        for (const r of p.reasons) if (!r.startsWith('lien avec ')) s.keys.add(r);
        acc.set(k, s);
      }
    }
  }

  const degree = (id: string) => g.neighbours.get(id)?.size ?? 0;
  return [...acc.values()]
    .filter((s) => s.common.size >= MIN_COMMON)
    .sort((u, v) => v.common.size - u.common.size)
    .slice(0, MAX_SIGNALS)
    .map((s) => ({
      a: { dossierId: s.dx, elementId: s.x, label: g.label.get(s.x) ?? '', degree: degree(s.x) },
      b: { dossierId: s.dy, elementId: s.y, label: g.label.get(s.y) ?? '', degree: degree(s.y) },
      common: [...s.common].sort(),
      keys: [...s.keys],
    }));
}
