// ─── Checks on the model's cross-dossier observations ───────
//
// What the code can verify in an observation, once real names are back:
// - the elements it cites exist in the dossier it gives them (an element's
//   name, or a property value such as a wallet held by an account);
// - it cites elements of two dossiers at least: an observation about one
//   dossier only is left out (the analysis is between dossiers);
// - it does not rest only on entities common to the dossiers but linked to
//   a large share of each (a hospital, a provider): flagged, not removed.
// Free text ("X also appears in dossier A") stays to be read.

import type { CrossPattern } from '../types/neurone.ts';
import type { DossierData } from './crossContextBuilder.ts';
import { nameKey } from './crossIdentity.ts';

/** An element linked to more than this share of its dossier (and than MIN_HUB) is very linked */
const HUB_SHARE = 0.005;
const MIN_HUB = 10;

interface DossierLookup {
  id: string;
  name: string;
  /** Name key → degree of the most linked element of that name */
  degreeOf: Map<string, number>;
  /** Name keys of property values (a wallet, an IP held as a property) */
  values: Set<string>;
  hub: number;
}

function lookups(dossiers: DossierData[]): DossierLookup[] {
  return dossiers.map((d) => {
    const degree = new Map<string, number>();
    for (const l of d.links) {
      degree.set(l.fromId, (degree.get(l.fromId) ?? 0) + 1);
      degree.set(l.toId, (degree.get(l.toId) ?? 0) + 1);
    }
    const degreeOf = new Map<string, number>();
    const values = new Set<string>();
    for (const e of d.elements) {
      const k = nameKey(e.label);
      degreeOf.set(k, Math.max(degreeOf.get(k) ?? 0, degree.get(e.id) ?? 0));
      for (const p of e.properties ?? []) {
        if (typeof p.value === 'string' && p.value.trim()) values.add(nameKey(p.value));
      }
    }
    return { id: d.dossier.id, name: d.dossier.name, degreeOf, values, hub: Math.max(MIN_HUB, HUB_SHARE * d.elements.length) };
  });
}

export interface CheckedPatterns {
  patterns: CrossPattern[];
  /** Observations left out: they cited elements of one dossier only */
  discarded: number;
}

export function checkPatterns(patterns: CrossPattern[], dossiers: DossierData[]): CheckedPatterns {
  const all = lookups(dossiers);
  const byId = new Map(all.map((d) => [d.id, d]));
  const byName = new Map(all.map((d) => [d.name, d]));
  const kept: CrossPattern[] = [];
  let discarded = 0;

  for (const p of patterns) {
    const unknownLabels: string[] = [];
    const citing = new Set<string>();
    // Elements cited, per dossier, that exist there as elements
    const cited = new Map<string, string[]>();
    for (const inv of p.involvedDossiers) {
      const d = byId.get(inv.dossierId) ?? byName.get(inv.dossierName);
      if (!d) continue;
      for (const label of inv.relevantLabels) {
        const k = nameKey(label);
        if (d.degreeOf.has(k)) {
          citing.add(d.id);
          cited.set(d.id, [...(cited.get(d.id) ?? []), k]);
        } else if (d.values.has(k)) {
          citing.add(d.id);
        } else {
          unknownLabels.push(`${label} (${d.name})`);
        }
      }
    }
    const anyLabel = p.involvedDossiers.some((inv) => inv.relevantLabels.length > 0);
    if (anyLabel && citing.size < 2) {
      discarded++;
      continue;
    }
    // Every element cited is in all the dossiers cited, and very linked in each
    const sides = [...cited.keys()].map((id) => byId.get(id)!);
    const keys = new Set([...cited.values()].flat());
    const onlyCommonHubs = sides.length >= 2 && keys.size > 0
      && [...keys].every((k) => sides.every((d) => (d.degreeOf.get(k) ?? -1) > d.hub));
    kept.push({
      ...p,
      ...((unknownLabels.length > 0 || onlyCommonHubs) && {
        checks: {
          ...(unknownLabels.length > 0 && { unknownLabels }),
          ...(onlyCommonHubs && { onlyCommonHubs }),
        },
      }),
    });
  }
  return { patterns: kept, discarded };
}
