// ─── Report material for large dossiers ────────────────────
//
// When the graph context does not fit the model window, the report tasks
// get a compact material assembled by the code instead of a cut context:
//   - report: dossier card, computed signals, full cards (get) of the most
//     linked elements of each type, up to the budget;
//   - section: dossier card, cards of the elements the sections cite, then
//     the most linked ones;
//   - verification: cards of the elements the report cites.
// The model needs names to write: labels go out (pseudonymized for a remote
// endpoint), and the short ids it may copy are removed from its text.

import type { SanitizeMap } from '../types/neurone.ts';
import { sanitizeText, desanitizeText } from './sanitizationService.ts';
import { buildDossierIndex } from './graphTools/fromHost.ts';
import type { GraphIndex } from './graphTools/graphIndex.ts';
import { ToolSession } from './graphTools/session.ts';
import type { LabelCodec } from './graphTools/session.ts';
import { runTool } from './graphTools/tools.ts';
import { dossierCard, mostLinkedByType } from './graphTools/card.ts';
import { computeSignals, renderSignals } from './graphTools/signals.ts';

export type ReportTask = 'report' | 'section' | 'verification';

export interface ReportMaterial {
  text: string;
  session: ToolSession;
  /** Elements whose full card is in the material */
  profiled: number;
}

/** Elements a text cites: [[Label|uuid]] references, then full labels written in it */
export function elementsCitedIn(index: GraphIndex, text: string): string[] {
  const ids = new Set<string>();
  for (const m of text.matchAll(/\[\[[^|\]]+?\\*\|([^\]]+)\]\]/g)) if (index.elements.has(m[1]!)) ids.add(m[1]!);
  for (const id of index.labelsIn(text, 500)) ids.add(id);
  return [...ids];
}

/** Elements carrying content (notes, events, sources), richest first */
function contentRich(index: GraphIndex): string[] {
  return [...index.elements.values()]
    .map((e) => ({ id: e.id, score: Math.min(e.notes.length, 2000) / 100 + e.eventIds.length * 2 + e.sourceCount * 3 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.id);
}

/** Lists merged by taking one item of each in turn */
function roundRobin(lists: string[][]): string[] {
  const out: string[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
  return out;
}

/** Most linked elements, taking each type in turn so no type crowds out the others */
export function interleavedMostLinked(session: ToolSession): string[] {
  const groups = mostLinkedByType(session, 60, 10).map((g) => g.items.map((e) => e.id));
  const out: string[] = [];
  for (let i = 0; groups.some((g) => i < g.length); i++) for (const g of groups) if (i < g.length) out.push(g[i]!);
  return out;
}

export function buildReportMaterial(p: {
  dossierId: string;
  task: ReportTask;
  /** Text whose cited elements come first (sections, report to check) */
  citedText?: string;
  budgetChars: number;
  sanitizeMap: SanitizeMap | null;
}): ReportMaterial {
  const map = p.sanitizeMap;
  const codec: LabelCodec | undefined = map
    ? { encode: (_id, label) => sanitizeText(label, map), decode: (t) => { const r = desanitizeText(t, map); return r !== t ? r : null; } }
    : undefined;
  const index = buildDossierIndex(p.dossierId);
  const session = new ToolSession(index, codec);
  const sanitize = (t: string) => (map ? sanitizeText(t, map) : t);

  const parts: string[] = [];
  if (p.task !== 'verification') parts.push(dossierCard(session));
  const signals = p.task === 'report' ? computeSignals(index) : [];
  if (p.task === 'report') {
    if (signals.length > 0) {
      parts.push(`Signaux calculés sur tout le dossier :\n${renderSignals(signals, index,
        (id) => `${session.label(id)} [${session.short('e', id)}]`)}`);
    }
  }

  const cited = p.citedText ? elementsCitedIn(index, p.citedText) : [];
  let order: string[];
  if (p.task === 'verification') order = cited;
  else if (p.task === 'section') order = [...new Set([...cited, ...interleavedMostLinked(session)])];
  else {
    // Full report: what the analyst already cites first, then in turn the
    // elements of the signals, the elements rich in content (notes, events,
    // sources: a suspect cited once may have few links) and the most linked
    const signalIds = signals.flatMap((sg) => sg.elementIds);
    order = [...new Set([...cited, ...roundRobin([signalIds, contentRich(index), interleavedMostLinked(session)])])];
  }

  let used = parts.reduce((n, s) => n + s.length + 2, 0);
  const cards: string[] = [];
  for (const id of order) {
    const card = JSON.stringify(runTool('get', { id: session.short('e', id) }, { session }));
    if (used + card.length + 1 > p.budgetChars) {
      if (cards.length === 0 && p.task === 'verification') continue;
      break;
    }
    cards.push(card);
    used += card.length + 1;
  }
  if (cards.length > 0) {
    // The model must not take a selection for the whole dossier
    const head = cards.length < index.elements.size
      ? `Fiches détaillées de ${cards.length} éléments choisis parmi les ${index.elements.size} du dossier (les plus significatifs ; les effectifs, liens et signaux ci-dessus portent sur le dossier entier) :`
      : 'Fiches des éléments :';
    parts.push(`${head}\n${cards.join('\n')}`);
  }

  return { text: sanitize(parts.join('\n\n')), session, profiled: cards.length };
}

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The model's text with the short ids it copied from the material replaced
 * by names. Whitespace is left as is (report Markdown: nested lists).
 */
export function withoutShortIds(text: string, session: ToolSession): string {
  // A ZN reference written with a short id ("[[Label|e12]]", as the report
  // prompts ask for one with a uuid): the label in bold, which the report
  // then links to the element like any other name
  let out = text.replace(/(\*{0,2})\[\[([^|\]]+?)\\*\|\s*(e\d{1,5})\s*\]\](\*{0,2})/g, (_m, _b1: string, label: string, ref: string) => {
    const uuid = session.uuid(ref);
    const known = uuid ? session.index.elements.get(uuid)?.label : undefined;
    return `**${known ?? label.trim()}**`;
  });
  // The id may be wrapped in matching signs: (e12), [e12], [(e12)], ([e12]), with backticks
  const wrapped = (ref: string) => {
    const r = `[ \\t]*\`?${ref}\`?[ \\t]*`;
    return `(?:\\[\\(${r}\\)\\]|\\(\\[${r}\\]\\)|\\[${r}\\]|\\(${r}\\))`;
  };
  for (const ref of new Set(text.match(/\be\d{1,5}\b/g) ?? [])) {
    const uuid = session.uuid(ref);
    const label = uuid ? session.index.elements.get(uuid)?.label : undefined;
    if (!label) continue;
    const l = escapeRe(label);
    const w = wrapped(ref);
    out = out
      // "Label (e12)", "**Label** [(e12)]": the id and its signs go, the label stays as written
      .replace(new RegExp(`(${l}\\*{0,2})[ \\t]*${w}`, 'g'), '$1')
      // "e12 Label", "[e12] Label"
      .replace(new RegExp(`(?:${w}|\`?\\b${ref}\\b\`?)[ \\t:–-]+(\\*{0,2}${l})`, 'g'), '$1')
      // id alone, with its signs or not: its label
      .replace(new RegExp(w, 'g'), label)
      .replace(new RegExp(`\`?\\b${ref}\\b\`?`, 'g'), label)
      // "**e12** **Label**" became the label twice: once is enough
      .replace(new RegExp(`(\\*{0,2}${l}\\*{0,2})(?:[ \\t]*[,:–-]?[ \\t]*\\*{0,2}${l}\\*{0,2})+`, 'g'), '$1');
  }
  return out;
}
