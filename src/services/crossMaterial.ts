// ─── Cross-analysis material for large dossiers ────────────
//
// When the dossiers do not fit the model window, each one goes out as a
// computed card (types, link labels, most linked elements) followed by the
// full cards (get) of its elements that match the other dossiers, then of
// its most linked ones, within an equal share of the budget. Short ids are
// prefixed by the dossier (d1e12, d2e12) so they stay distinct; the model's
// text gets labels back.

import type { CrossEntityMatch } from '../types/neurone.ts';
import type { DossierData } from './crossContextBuilder.ts';
import { buildIndexFromData } from './graphTools/fromHost.ts';
import type { RawElement, RawLink } from './graphTools/graphIndex.ts';
import { ToolSession } from './graphTools/session.ts';
import { runTool } from './graphTools/tools.ts';
import { dossierCard } from './graphTools/card.ts';
import { interleavedMostLinked, withoutShortIds } from './reportMaterial.ts';

export interface CrossMaterial {
  text: string;
  /** One session per dossier, in the order of the dossiers */
  sessions: ToolSession[];
}

/** Short ids of a dossier's text, prefixed by the dossier's rank */
const prefixed = (text: string, rank: number) => text.replace(/\be(\d{1,5})\b/g, `d${rank}e$1`);

/** Elements of each dossier found by the matches, strongest match first */
function matchedIds(matches: CrossEntityMatch[]): Map<string, string[]> {
  // Same entities (probable, then possible), then a shared identifier, then a name
  const weight = (m: CrossEntityMatch) => (m.sameEntity === 'probable' ? 4 : m.sameEntity === 'possible' ? 3 : m.type === 'property' ? 2 : m.type === 'label' ? 1 + m.similarity : 0);
  const out = new Map<string, string[]>();
  // A tag shared by thousands of elements says nothing about any of them
  for (const m of [...matches].filter((m) => m.type !== 'tag').sort((a, b) => weight(b) - weight(a))) {
    for (const e of m.entities) {
      const list = out.get(e.dossierId) ?? [];
      list.push(e.elementId);
      out.set(e.dossierId, list);
    }
  }
  return out;
}

export function buildCrossMaterial(
  dossiers: DossierData[],
  matches: CrossEntityMatch[],
  budgetChars: number,
  /** Per dossier, elements whose cards go before the matched ones (computed signals) */
  first?: Map<string, string[]>,
): CrossMaterial {
  const matched = matchedIds(matches);
  const share = Math.floor(budgetChars / Math.max(1, dossiers.length));
  const sessions: ToolSession[] = [];
  const parts: string[] = [];

  dossiers.forEach((inv, k) => {
    const rank = k + 1;
    const index = buildIndexFromData(inv.elements as unknown as RawElement[], inv.links as unknown as RawLink[]);
    const session = new ToolSession(index);
    sessions.push(session);

    const head = [`# Enquete: ${inv.dossier.name} (id: ${inv.dossier.id})`];
    if (inv.dossier.description) head.push(inv.dossier.description.slice(0, 300));
    if (inv.dossier.tags.length > 0) head.push(`Tags: ${inv.dossier.tags.join(', ')}`);
    head.push(prefixed(dossierCard(session), rank));
    let used = head.reduce((n, s) => n + s.length + 1, 0);

    const order = [...new Set([
      ...(first?.get(inv.dossier.id) ?? []).filter((id) => index.elements.has(id)),
      ...(matched.get(inv.dossier.id) ?? []).filter((id) => index.elements.has(id)),
      ...interleavedMostLinked(session),
    ])];
    const cards: string[] = [];
    for (const id of order) {
      const card = prefixed(JSON.stringify(runTool('get', { id: session.short('e', id) }, { session })), rank);
      if (used + card.length + 1 > share) break;
      cards.push(card);
      used += card.length + 1;
    }
    if (cards.length > 0) {
      head.push(`Fiches détaillées de ${cards.length} éléments choisis parmi les ${index.elements.size} de cette enquête (d'abord ceux des signaux calculés et ceux qui ont une correspondance dans une autre enquête, puis les plus reliés ; les effectifs ci-dessus portent sur l'enquête entière) :\n${cards.join('\n')}`);
    }
    parts.push(`${head.join('\n')}\n\n---`);
  });

  return { text: parts.join('\n\n'), sessions };
}

/** The model's text with the dossier-prefixed ids replaced by labels */
export function crossRefsToLabels(text: string, sessions: ToolSession[]): string {
  let out = text;
  sessions.forEach((session, k) => {
    const rank = k + 1;
    if (!new RegExp(`\\bd${rank}e\\d`).test(out)) return;
    out = withoutShortIds(out.replace(new RegExp(`\\bd${rank}(e\\d{1,5})\\b`, 'g'), '$1'), session);
  });
  return out;
}
