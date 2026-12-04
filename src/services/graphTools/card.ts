// ─── Dossier card ───────────────────────────────────────────
//
// Deterministic overview of the dossier for the synthesis route: computed
// by the code, no model. Until the precomputed summaries exist (phase 5),
// the synthesis works from this card alone.

import type { ToolSession } from './session.ts';

function day(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Most linked elements of each type (the most numerous types first) */
export function mostLinkedByType(session: ToolSession, perType = 3, maxTypes = 6):
  { type: string; items: { id: string; label: string; degree: number }[] }[] {
  const index = session.index;
  const counts = new Map<string, number>();
  for (const e of index.elements.values()) {
    const t = e.type ?? '(sans type)';
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const byType = new Map<string, { id: string; label: string; degree: number }[]>();
  const sortedEls = [...index.elements.values()]
    .sort((a, b) => index.degree(b.id) - index.degree(a.id) || a.label.localeCompare(b.label));
  for (const e of sortedEls) {
    const t = e.type ?? '(sans type)';
    const list = byType.get(t) ?? [];
    if (list.length < perType && index.degree(e.id) > 0) {
      list.push({ id: e.id, label: e.label, degree: index.degree(e.id) });
      byType.set(t, list);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, maxTypes)
    .filter(([t]) => byType.has(t))
    .map(([t]) => ({ type: t, items: byType.get(t)! }));
}

export function dossierCard(session: ToolSession, perType = 3, maxTypes = 6): string {
  const index = session.index;
  const types = new Map<string, number>();
  let first = Infinity;
  let last = -Infinity;
  for (const e of index.elements.values()) {
    const t = e.type ?? '(sans type)';
    types.set(t, (types.get(t) ?? 0) + 1);
    if (e.date != null) { first = Math.min(first, e.date); last = Math.max(last, e.dateEnd ?? e.date); }
  }
  for (const ev of index.eventsByDate) { first = Math.min(first, ev.date); last = Math.max(last, ev.dateEnd ?? ev.date); }
  const linkLabels = new Map<string, number>();
  // For each link label, the type pairs it joins (written from → to)
  const labelPairs = new Map<string, Map<string, number>>();
  const linksPerType = new Map<string, number>();
  const typeOf = (id: string) => index.elements.get(id)?.type ?? '(sans type)';
  for (const l of index.links.values()) {
    const k = l.label || '(sans libellé)';
    linkLabels.set(k, (linkLabels.get(k) ?? 0) + 1);
    const pair = `${typeOf(l.from)} → ${typeOf(l.to)}`;
    const pairs = labelPairs.get(k) ?? new Map<string, number>();
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
    labelPairs.set(k, pairs);
    linksPerType.set(typeOf(l.from), (linksPerType.get(typeOf(l.from)) ?? 0) + 1);
    if (l.to !== l.from) linksPerType.set(typeOf(l.to), (linksPerType.get(typeOf(l.to)) ?? 0) + 1);
  }
  // Most linked elements of each type, so one very linked type does not hide the others
  const sorted = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);

  const lines = [
    'Fiche du dossier (calculée, sans résumé) :',
    `- ${index.elements.size} éléments, ${index.links.size} liens, ${index.events.size} événements datés`,
    `- Types : ${sorted(types, 12).map(([t, n]) => `${t} ${n}`).join(', ')}`,
  ];
  if (Number.isFinite(first)) lines.push(`- Période couverte : ${day(first)} → ${day(last)}`);
  if (linkLabels.size > 0) {
    lines.push('- Liens les plus fréquents :');
    for (const [label, n] of sorted(linkLabels, 8)) {
      const pairs = sorted(labelPairs.get(label)!, 2).map(([p]) => p).join(' ; ');
      lines.push(`  - ${label} ${n} (${pairs})`);
    }
  }
  // Average number of links per element of each type: the density, stated
  const density = sorted(types, 12)
    .map(([t, n]) => [t, Math.round((linksPerType.get(t) ?? 0) / n)] as const)
    .sort((a, b) => b[1] - a[1]);
  if (linkLabels.size > 0) lines.push(`- Liens par élément, en moyenne : ${density.map(([t, a]) => `${t} ${a}`).join(', ')}`);
  lines.push('- Éléments les plus reliés, par type :');
  for (const { type, items } of mostLinkedByType(session, perType, maxTypes)) {
    lines.push(`  - ${type} : ${items.map((e) => `${session.label(e.id)} [${session.short('e', e.id)}] (${e.degree} ${e.degree === 1 ? 'lien' : 'liens'})`).join(', ')}`);
  }
  return lines.join('\n');
}
