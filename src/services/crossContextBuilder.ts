// ─── Cross Context Builder ──────────────────────────────────
//
// Serializes data from multiple investigations into compact
// context for the cross-analysis LLM prompt.
// Does NOT read from ZN stores — takes data as parameters.

import type { Element, Link } from 'zeroneurone-app/src/types/index.ts';
import type { CrossEntityMatch } from '../types/neurone.ts';
import { fmtDate, fmtProps } from './contextBuilderService.ts';
import { formatLocalDate } from '../utils/dateFormat.ts';

// ─── Types ──────────────────────────────────────────────────

export interface DossierData {
  dossier: {
    id: string;
    name: string;
    description: string;
    tags: string[];
  };
  elements: Element[];
  links: Link[];
}

// ─── Build cross-context ────────────────────────────────────

/**
 * The dossiers as text within `budgetChars`: in full when they fit, then
 * without properties and notes; null when even that overshoots (the caller
 * then sends a computed material, see crossMaterial.ts).
 */
export function buildCrossContext(dossiers: DossierData[], budgetChars: number): string | null {
  const full = renderCrossContext(dossiers, false);
  if (full.length <= budgetChars) return full;
  const compact = renderCrossContext(dossiers, true);
  return compact.length <= budgetChars ? compact : null;
}

function renderCrossContext(dossiers: DossierData[], isCompact: boolean): string {
  const lines: string[] = [];

  for (const inv of dossiers) {
    const elements = inv.elements.filter((e) => !e.isGroup && !e.isAnnotation);
    const links = inv.links;

    lines.push(`# Enquete: ${inv.dossier.name} (id: ${inv.dossier.id})`);
    if (inv.dossier.description) {
      lines.push(inv.dossier.description.slice(0, 300));
    }
    if (inv.dossier.tags.length > 0) {
      lines.push(`Tags: ${inv.dossier.tags.join(', ')}`);
    }
    lines.push(`Elements: ${elements.length} | Liens: ${links.length}`);
    lines.push('');

    // Elements
    lines.push('## Entites');
    for (const e of elements) {
      const tags = e.tags.length > 0 ? ` [${e.tags.join(', ')}]` : '';
      const date = fmtDate(e.date);
      const dateStr = date ? ` (${date})` : '';
      lines.push(`- ${e.label}${tags}${dateStr}`);

      if (!isCompact) {
        const props = fmtProps(e.properties);
        const propEntries = Object.entries(props);
        if (propEntries.length > 0) {
          for (const [k, v] of propEntries) {
            lines.push(`  ${k}: ${v}`);
          }
        }
        if (e.notes) {
          lines.push(`  Notes: ${e.notes.slice(0, 150)}`);
        }
        if (e.events.length > 0) {
          for (const ev of e.events) {
            lines.push(`  Evt: [${formatLocalDate(ev.date)}] ${ev.label}`);
          }
        }
      }
    }
    lines.push('');

    // Links
    if (links.length > 0) {
      lines.push('## Liens');
      const labelMap = new Map(elements.map((e) => [e.id, e.label]));
      for (const l of links) {
        const from = labelMap.get(l.fromId) ?? '?';
        const to = labelMap.get(l.toId) ?? '?';
        const arrow = l.direction === 'none' ? '—' : '→';
        const date = fmtDate(l.date);
        const dateStr = date ? ` [${date}]` : '';
        lines.push(`- ${from} ${arrow} ${to}: ${l.label}${dateStr}`);

        if (!isCompact) {
          const props = fmtProps(l.properties);
          const propEntries = Object.entries(props);
          if (propEntries.length > 0) {
            for (const [k, v] of propEntries) {
              lines.push(`  ${k}: ${v}`);
            }
          }
        }
      }
      lines.push('');
    }

    lines.push('---');
    lines.push('');
  }

  return lines.join('\n');
}

// ─── Format algorithmic matches ─────────────────────────────

export function formatAlgorithmicMatches(matches: CrossEntityMatch[], maxChars = Infinity): string {
  if (matches.length === 0) return 'Aucune correspondance algorithmique detectee.';

  // Strongest first: same name and identifier, shared identifiers, closest
  // names (possible namesakes), then tags
  const rank = (m: CrossEntityMatch) => (m.sameEntity === 'probable' ? 5 : m.sameEntity === 'possible' ? 4 : m.type === 'property' ? 3 : m.type === 'label' ? 1 + m.similarity : 0);
  const sorted = [...matches].sort((a, b) => rank(b) - rank(a));
  const MAX_SHOWN = 6;

  const lines: string[] = [];
  lines.push(`${matches.length} correspondance(s) detectee(s) :`);
  lines.push('');
  let used = lines.join('\n').length;
  let written = 0;

  for (const match of sorted) {
    const shown = match.entities.slice(0, MAX_SHOWN)
      .map((e) => `${e.label} (${e.dossierName})`)
      .join(' <-> ');
    const more = match.entities.length > MAX_SHOWN ? ` (+${match.entities.length - MAX_SHOWN} autres)` : '';
    const entities = shown + more;
    const pct = Math.round(match.similarity * 100);

    let line: string;
    switch (match.type) {
      case 'label':
        line = match.sameEntity === 'probable'
          ? `- Meme entite probable (nom ${pct}%, reconnue par : ${match.corroboratedBy!.join(', ')}): ${entities}`
          : match.sameEntity === 'possible'
            ? `- Meme entite possible, a confirmer : deux elements distincts, peut-etre homonymes (nom ${pct}%, rapproches seulement par : ${match.corroboratedBy!.join(', ')}): ${entities}`
            : `- Noms similaires, homonymes possibles (${pct}%): ${entities}`;
        break;
      case 'property':
        line = `- Propriete commune (${match.matchKey}=${match.matchValue}): ${entities}`;
        break;
      case 'tag': {
        // A tag carried by many elements: counts per dossier, not names
        const perDossier = new Map<string, number>();
        for (const e of match.entities) perDossier.set(e.dossierName, (perDossier.get(e.dossierName) ?? 0) + 1);
        line = match.entities.length > MAX_SHOWN
          ? `- Tag partage "${match.matchValue}": ${[...perDossier].map(([d, n]) => `${n} elements (${d})`).join(', ')}`
          : `- Tag partage "${match.matchValue}": ${entities}`;
        break;
      }
      default:
        continue;
    }
    if (used + line.length + 1 > maxChars) break;
    lines.push(line);
    used += line.length + 1;
    written++;
  }
  if (written < sorted.length) lines.push(`- ... ${sorted.length - written} autres correspondances non detaillees`);

  return lines.join('\n');
}
