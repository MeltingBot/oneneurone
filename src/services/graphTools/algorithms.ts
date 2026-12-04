// ─── Graph algorithms for the tools ─────────────────────────
//
// Breadth-first searches on the undirected adjacency of a GraphIndex.
// Linear in the size of the explored part; no recursion, no DOM.

import type { GraphIndex } from './graphIndex.ts';

export interface Reached { id: string; depth: number; viaLink: string; viaElement: string }

/**
 * Elements within `depth` links of `start` (start excluded), in BFS order.
 * `acceptLink` and `acceptElement` leave out links and elements (neither
 * reached nor crossed).
 */
export function neighborhood(
  index: GraphIndex,
  start: string,
  depth: number,
  acceptLink: (linkId: string) => boolean = () => true,
  acceptElement: (elementId: string) => boolean = () => true,
): Reached[] {
  const seen = new Set<string>([start]);
  const out: Reached[] = [];
  let frontier = [start];
  for (let d = 1; d <= depth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const n of index.neighbors(id)) {
        if (seen.has(n.other) || !acceptLink(n.linkId) || !acceptElement(n.other)) continue;
        seen.add(n.other);
        out.push({ id: n.other, depth: d, viaLink: n.linkId, viaElement: id });
        next.push(n.other);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * Shortest path from `from` to `to`, at most `maxLength` links, as
 * [element, link, element, …]. Elements in `excluded` are not crossed
 * (they can still be an end). Null when there is none within the limit.
 */
export function shortestPath(
  index: GraphIndex,
  from: string,
  to: string,
  maxLength: number,
  excluded: ReadonlySet<string>,
): string[] | null {
  if (from === to) return [from];
  const prev = new Map<string, { link: string; node: string }>();
  const seen = new Set<string>([from]);
  let frontier = [from];
  for (let d = 1; d <= maxLength && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      if (id !== from && excluded.has(id)) continue;
      for (const n of index.neighbors(id)) {
        if (seen.has(n.other)) continue;
        seen.add(n.other);
        prev.set(n.other, { link: n.linkId, node: id });
        if (n.other === to) return rebuild(prev, from, to);
        next.push(n.other);
      }
    }
    frontier = next;
  }
  return null;
}

function rebuild(prev: Map<string, { link: string; node: string }>, from: string, to: string): string[] {
  const out: string[] = [to];
  let cur = to;
  while (cur !== from) {
    const p = prev.get(cur)!;
    out.push(p.link, p.node);
    cur = p.node;
  }
  return out.reverse();
}

/** Distance and number of shortest paths from a set of sources */
interface Layered { dist: Map<string, number>; sigma: Map<string, number> }

function multiSourceBfs(
  index: GraphIndex,
  sources: ReadonlySet<string>,
  maxDepth: number,
  blocked: ReadonlySet<string>,
  deadline: number,
): Layered | null {
  const dist = new Map<string, number>();
  const sigma = new Map<string, number>();
  let frontier: string[] = [];
  for (const s of sources) { dist.set(s, 0); sigma.set(s, 1); frontier.push(s); }
  let steps = 0;
  for (let d = 1; d <= maxDepth && frontier.length > 0; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      // A blocked element is reached but not crossed
      if (d > 1 && blocked.has(id)) continue;
      const s = sigma.get(id)!;
      for (const n of index.neighbors(id)) {
        if ((++steps & 4095) === 0 && Date.now() > deadline) return null;
        const known = dist.get(n.other);
        if (known === undefined) {
          dist.set(n.other, d);
          sigma.set(n.other, s);
          next.push(n.other);
        } else if (known === d) {
          sigma.set(n.other, sigma.get(n.other)! + s);
        }
      }
    }
    frontier = next;
  }
  return { dist, sigma };
}

export interface Intermediary { id: string; paths: number; length: number }

export interface IntermediariesResult {
  items: Intermediary[];
  /** Links joining the two sets directly */
  direct: number;
  /** The search ran out of time */
  timedOut: boolean;
}

/**
 * Elements lying on short paths between two sets. Each candidate is scored
 * on the shortest paths that run through it: shortest from set A to it,
 * then shortest from it to set B, of total length ≤ maxLength. Scoring each
 * element on its own paths keeps intermediaries visible even when some
 * members of A and B are linked directly.
 * Members of either set and `excluded` elements are never candidates, and
 * paths do not cross them.
 */
export function intermediaries(
  index: GraphIndex,
  setA: ReadonlySet<string>,
  setB: ReadonlySet<string>,
  maxLength: number,
  excluded: ReadonlySet<string>,
  timeoutMs: number,
): IntermediariesResult {
  const deadline = Date.now() + timeoutMs;
  const blockedFromA = new Set<string>([...excluded, ...setB]);
  const blockedFromB = new Set<string>([...excluded, ...setA]);
  // An intermediary is at least one link away from each set
  const fromA = multiSourceBfs(index, setA, maxLength - 1, blockedFromA, deadline);
  const fromB = fromA && multiSourceBfs(index, setB, maxLength - 1, blockedFromB, deadline);

  let direct = 0;
  for (const a of setA) for (const n of index.neighbors(a)) if (setB.has(n.other)) direct++;

  if (!fromA || !fromB) return { items: [], direct, timedOut: true };

  const items: Intermediary[] = [];
  for (const [id, da] of fromA.dist) {
    if (da === 0 || setA.has(id) || setB.has(id) || excluded.has(id)) continue;
    const db = fromB.dist.get(id);
    if (db === undefined || db === 0 || da + db > maxLength) continue;
    items.push({ id, paths: fromA.sigma.get(id)! * fromB.sigma.get(id)!, length: da + db });
  }
  items.sort((x, y) => y.paths - x.paths || x.length - y.length || index.degree(y.id) - index.degree(x.id));
  return { items, direct, timedOut: false };
}
