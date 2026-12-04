// ─── Graph index from the open dossier ──────────────────────
//
// Builds the GraphIndex the tools work on from ZN's stores, over the same
// scope as the context sent today: the open tab, the filters and the query,
// without the elements hidden by hand, and only the links the query found
// when it bears on links (getScopedGraph).

import { getHostAPI } from '../../hostAPI.ts';
import { getScopedGraph } from '../contextBuilderService.ts';
import { GraphIndex } from './graphIndex.ts';
import type { RawElement, RawLink } from './graphIndex.ts';
import type { QueryEngine } from './tools.ts';

function inDossier(o: any, dossierId: string): boolean {
  return o.dossierId === dossierId || o.dossierId === '' || o.investigationId === dossierId;
}

export function buildDossierIndex(dossierId: string, options: { hubIds?: Iterable<string> } = {}): GraphIndex {
  const { stores } = getHostAPI();
  const store = stores.useDossierStore.getState();
  const scope = getScopedGraph(dossierId);

  const elements: RawElement[] = store.elements.filter((e: any) =>
    inDossier(e, dossierId) && !e.isGroup && !e.isAnnotation && (!scope.elementIds || scope.elementIds.has(e.id)));
  const kept = new Set(elements.map((e) => e.id));
  const links: RawLink[] = store.links.filter((l: any) =>
    inDossier(l, dossierId) && kept.has(l.fromId) && kept.has(l.toId) && (!scope.linkIds || scope.linkIds.has(l.id)));
  return buildIndexFromData(elements, links, options);
}

/**
 * GraphIndex over elements and links given as such (a dossier read from the
 * repositories, not open): groups and annotations are left out.
 */
export function buildIndexFromData(
  rawElements: RawElement[],
  rawLinks: RawLink[],
  options: { hubIds?: Iterable<string> } = {},
): GraphIndex {
  const { stores } = getHostAPI();
  const elements = rawElements.filter((e: any) => !e.isGroup && !e.isAnnotation);
  const kept = new Set(elements.map((e) => e.id));
  const links = rawLinks.filter((l) => kept.has(l.fromId) && kept.has(l.toId));

  // An element's type is its first tag naming a TagSet; salient properties
  // are the TagSet's suggested ones (GoNeurone profiles declare them)
  const typeNames: string[] = [];
  const salientProperties: Record<string, string[]> = {};
  const tagSets = stores.useTagSetStore?.getState().tagSets;
  if (tagSets) {
    for (const ts of tagSets.values()) {
      typeNames.push(ts.name);
      const keys = (ts.suggestedProperties ?? []).map((p: any) => p.key).filter(Boolean);
      if (keys.length > 0) salientProperties[ts.name] = keys;
    }
  }

  // Betweenness when ZN's insights computed it (insights panel)
  let betweenness: Map<string, number> | undefined;
  const centrality = stores.useInsightsStore?.getState().centrality;
  if (Array.isArray(centrality) && centrality.length > 0) {
    betweenness = new Map();
    for (const c of centrality) if (kept.has(c.elementId)) betweenness.set(c.elementId, c.betweenness ?? 0);
  }

  return new GraphIndex({ elements, links, typeNames, salientProperties, hubIds: options.hubIds, betweenness });
}

/**
 * ZN's query engine (ZN `features.queryEngine`), restricted to the index's
 * elements. Null when the host does not expose it.
 */
export function hostQueryEngine(index: GraphIndex): QueryEngine | null {
  const api = getHostAPI();
  const engine = api.features?.queryEngine ? api.query : undefined;
  if (!engine || typeof engine.evaluate !== 'function') return null;
  return {
    evaluate: (text, options) => engine.evaluate(text, { within: options?.within ?? index.elements.keys() }),
  };
}
