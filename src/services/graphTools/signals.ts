// ─── Signals ────────────────────────────────────────────────
//
// Facts computed by the code on a large dossier, for the impulses: values
// shared by several elements (address, IBAN, phone), many common neighbours
// between two elements of the same type, a sharp rise of an element's links
// in its last year, neighbours unusually far for the type, a property value
// out of proportion with the number of links. No model: the model only
// words them. Each signal is guarded against noise (thresholds relative to
// the element's type and absolute), and their number is capped.

import type { GraphIndex, IndexedElement, LatLng } from './graphIndex.ts';
import { normalizeText, normalizeIdentifier } from './text.ts';

export type SignalKind = 'shared_value' | 'shared_neighbors' | 'growth' | 'distance' | 'ratio';

export interface Signal {
  kind: SignalKind;
  elementIds: string[];
  /** Figures and names of properties, never values that could identify someone */
  facts: Record<string, string | number | Record<string, number>>;
  /** Strength within its kind, for ranking */
  score: number;
}

export interface SignalOptions {
  /** Types left out (analysis options) */
  excludedTypes?: string[];
  /** Signals kept per kind */
  perKind?: Partial<Record<SignalKind, number>>;
}

const DEFAULT_PER_KIND: Record<SignalKind, number> = {
  shared_value: 8, shared_neighbors: 6, growth: 5, distance: 5, ratio: 5,
};

/** Above this, a value shared by that many elements is a default value, not a clue */
const MAX_SHARED = 50;
/** A date written YYYY-MM-DD or DD/MM/YYYY (also with dots) */
const DATE_VALUE = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.]\d{1,2}[/.]\d{4})/;

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

function haversineKm(a: LatLng, b: LatLng): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const typeOf = (e: IndexedElement | undefined) => e?.type ?? '(sans type)';

export function computeSignals(index: GraphIndex, options: SignalOptions = {}): Signal[] {
  const excluded = new Set((options.excludedTypes ?? []).map(normalizeText));
  const kept = (e: IndexedElement) => !excluded.has(normalizeText(typeOf(e)));
  const elements = [...index.elements.values()].filter(kept);
  const perKind = { ...DEFAULT_PER_KIND, ...options.perKind };
  const out: Signal[] = [];
  const top = (kind: SignalKind, list: Signal[]) =>
    out.push(...list.sort((a, b) => b.score - a.score).slice(0, perKind[kind]));

  // ── Values shared by several elements, on identifying properties ──
  // A property is identifying when nearly all its values are distinct
  // (address, IBAN, phone), unlike "Ville: Toulouse". Dates are left out:
  // two people born the same day is no clue.
  {
    const byKey = new Map<string, { name: string; values: Map<string, Set<string>>; count: number }>();
    for (const e of elements) {
      for (const [k, v] of e.props) {
        if (DATE_VALUE.test(v.trim())) continue;
        const value = normalizeIdentifier(v) ?? normalizeText(v);
        if (value.length < 4) continue;
        const key = normalizeText(k);
        const entry = byKey.get(key) ?? { name: k, values: new Map(), count: 0 };
        entry.count++;
        const set = entry.values.get(value) ?? new Set<string>();
        set.add(e.id);
        entry.values.set(value, set);
        byKey.set(key, entry);
      }
    }
    // Per property, its shared values, the most shared first
    const perProperty: Signal[][] = [];
    for (const { name, values, count } of byKey.values()) {
      // Below 10 carriers, whether a property identifies its elements cannot be judged
      if (count < 10 || values.size / count < 0.8) continue;
      const groups = [...values.values()].filter((ids) => ids.size >= 2 && ids.size <= MAX_SHARED);
      if (groups.length === 0) continue;
      perProperty.push(groups
        .sort((a, b) => b.size - a.size)
        .map((ids) => ({
          kind: 'shared_value' as const,
          elementIds: [...ids],
          facts: {
            property: name,
            elements: ids.size,
            shared_values: groups.length,
            distinct_share: Math.round((values.size / count) * 100),
          },
          score: ids.size,
        })));
    }
    // One property after the other, so a property with many shared values
    // does not take every place
    perProperty.sort((a, b) => b[0]!.score - a[0]!.score);
    const picked: Signal[] = [];
    for (let i = 0; picked.length < perKind.shared_value && perProperty.some((l) => i < l.length); i++) {
      for (const l of perProperty) {
        if (i < l.length && picked.length < perKind.shared_value) picked.push(l[i]!);
      }
    }
    out.push(...picked);
  }

  // ── Many common neighbours between two elements of the same type ──
  {
    const pairs = new Map<string, number>();
    for (const m of index.elements.values()) {
      if (index.hubs.has(m.id)) continue;
      const nbs = [...new Set(index.neighbors(m.id).map((n) => n.other))]
        .filter((id) => { const e = index.elements.get(id); return !!e && kept(e) && index.degree(id) >= 5; });
      // A very linked middle element would pair everything with everything
      if (nbs.length < 2 || nbs.length > 200) continue;
      for (let i = 0; i < nbs.length; i++) {
        for (let j = i + 1; j < nbs.length; j++) {
          const a = nbs[i]!;
          const b = nbs[j]!;
          if (typeOf(index.elements.get(a)) !== typeOf(index.elements.get(b))) continue;
          const key = a < b ? `${a}|${b}` : `${b}|${a}`;
          pairs.set(key, (pairs.get(key) ?? 0) + 1);
        }
      }
    }
    const list: Signal[] = [];
    for (const [key, shared] of pairs) {
      if (shared < 5) continue;
      const [a, b] = key.split('|') as [string, string];
      const da = new Set(index.neighbors(a).map((n) => n.other)).size;
      const db = new Set(index.neighbors(b).map((n) => n.other)).size;
      const jaccard = shared / (da + db - shared);
      if (jaccard < 0.15) continue;
      list.push({
        kind: 'shared_neighbors',
        elementIds: [a, b],
        facts: { common_neighbors: shared, share_of_smaller: Math.round((shared / Math.min(da, db)) * 100) },
        score: jaccard * Math.log2(1 + shared),
      });
    }
    top('shared_neighbors', list);
  }

  // ── Sharp rise of an element's links in its last year ──
  {
    const list: Signal[] = [];
    for (const e of elements) {
      const years = new Map<number, number>();
      let dated = 0;
      for (const n of index.neighbors(e.id)) {
        const d = index.links.get(n.linkId)?.date;
        if (d == null) continue;
        dated++;
        const y = new Date(d).getFullYear();
        years.set(y, (years.get(y) ?? 0) + 1);
      }
      if (dated < 10 || years.size < 2) continue;
      const ys = [...years.keys()].sort((a, b) => a - b);
      const last = ys[ys.length - 1]!;
      const lastCount = years.get(last)!;
      // Average of the earlier years, empty years included
      const span = last - ys[0]!;
      const before = (dated - lastCount) / span;
      if (lastCount < 10 || lastCount < 3 * before) continue;
      const byYear: Record<string, number> = {};
      for (let y = ys[0]!; y <= last; y++) byYear[String(y)] = years.get(y) ?? 0;
      list.push({
        kind: 'growth',
        elementIds: [e.id],
        facts: { by_year: byYear, last_year_vs_average: Math.round((lastCount / Math.max(before, 0.5)) * 10) / 10 },
        score: lastCount / Math.max(before, 0.5),
      });
    }
    top('growth', list);
  }

  // ── Neighbours unusually far, compared with the element's type ──
  {
    const medians = new Map<string, number>();
    for (const e of elements) {
      if (!e.geo) continue;
      const ds = [...new Set(index.neighbors(e.id).map((n) => n.other))]
        .map((id) => index.elements.get(id)?.geo)
        .filter((g): g is LatLng => !!g)
        .map((g) => haversineKm(e.geo!, g));
      if (ds.length >= 10) medians.set(e.id, median(ds));
    }
    const byType = new Map<string, number[]>();
    for (const [id, m] of medians) {
      const t = typeOf(index.elements.get(id));
      byType.set(t, [...(byType.get(t) ?? []), m]);
    }
    const list: Signal[] = [];
    for (const [id, m] of medians) {
      const t = typeOf(index.elements.get(id));
      const peers = byType.get(t)!;
      if (peers.length < 5) continue;
      const typical = median(peers);
      if (m < 20 || m < 3 * Math.max(typical, 1)) continue;
      list.push({
        kind: 'distance',
        elementIds: [id],
        facts: { median_km: Math.round(m), type_median_km: Math.round(typical * 10) / 10 },
        score: m / Math.max(typical, 1),
      });
    }
    top('distance', list);
  }

  // ── A numeric property out of proportion with the number of links ──
  {
    const byTypeProp = new Map<string, { name: string; rows: { id: string; value: number; ratio: number }[] }>();
    for (const e of elements) {
      const degree = index.degree(e.id);
      if (degree < 5) continue;
      for (const [k, v] of e.props) {
        const value = Number(v.replace(/\s/g, '').replace(',', '.'));
        if (!Number.isFinite(value) || value <= 0 || /^\d{4}-\d{2}/.test(v)) continue;
        const key = `${typeOf(e)}|${normalizeText(k)}`;
        const entry = byTypeProp.get(key) ?? { name: k, rows: [] };
        entry.rows.push({ id: e.id, value, ratio: value / degree });
        byTypeProp.set(key, entry);
      }
    }
    const list: Signal[] = [];
    for (const { name, rows } of byTypeProp.values()) {
      if (rows.length < 10) continue;
      // Identifiers (RPPS, SIREN…) are numbers but not quantities
      if (new Set(rows.map((r) => r.value)).size === rows.length && rows.every((r) => r.value > 1e6)) continue;
      const typical = median(rows.map((r) => r.ratio));
      if (typical <= 0) continue;
      for (const r of rows) {
        if (r.ratio < 3 * typical) continue;
        list.push({
          kind: 'ratio',
          elementIds: [r.id],
          facts: {
            property: name,
            value: r.value,
            links: index.degree(r.id),
            per_link: Math.round(r.ratio * 10) / 10,
            type_median_per_link: Math.round(typical * 10) / 10,
          },
          score: r.ratio / typical,
        });
      }
    }
    top('ratio', list);
  }

  return out;
}

/**
 * Signals as text for the model: short ids, types, property names and
 * figures. No label and no property value ever goes out this way.
 */
export function renderSignals(
  signals: Signal[],
  index: GraphIndex,
  ref: (elementId: string) => string,
): string {
  const who = (id: string) => `${ref(id)} (${typeOf(index.elements.get(id))})`;
  const fr = (n: number) => String(n).replace('.', ',');
  const lines = signals.map((s) => {
    const f = s.facts;
    switch (s.kind) {
      case 'shared_value':
        return `- valeur partagée : ${s.elementIds.slice(0, 12).map(who).join(', ')}${s.elementIds.length > 12 ? ` et ${s.elementIds.length - 12} autres` : ''} ont la même valeur pour « ${f.property} » (propriété aux valeurs distinctes pour ${f.distinct_share} % des éléments ; ${f.shared_values} valeur(s) de cette propriété partagée(s) par plusieurs éléments dans le dossier)`;
      case 'shared_neighbors':
        return `- voisins communs : ${who(s.elementIds[0]!)} et ${who(s.elementIds[1]!)} ont ${f.common_neighbors} voisins en commun (${f.share_of_smaller} % des voisins du moins relié des deux)`;
      case 'growth': {
        const years = Object.entries(f.by_year as Record<string, number>).map(([y, n]) => `${y} : ${n}`).join(', ');
        return `- hausse : ${who(s.elementIds[0]!)}, liens datés par année ${years} (dernière année ×${fr(f.last_year_vs_average as number)} par rapport à la moyenne des précédentes ; la dernière année peut être incomplète)`;
      }
      case 'distance':
        return `- distance : ${who(s.elementIds[0]!)}, voisins à ${f.median_km} km en médiane, contre ${fr(f.type_median_km as number)} km pour la médiane de son type`;
      case 'ratio':
        return `- proportion : ${who(s.elementIds[0]!)}, « ${f.property} » = ${f.value} pour ${f.links} liens, soit ${fr(f.per_link as number)} par lien, contre ${fr(f.type_median_per_link as number)} en médiane pour son type`;
    }
  });
  return lines.join('\n');
}
