// ─── Levenshtein distance & similarity ──────────────────────
//
// Shared utility — used by extractionService, crossAnalysisService,
// and coherenceService for label comparison.

// Two rows reused across calls: no allocation per comparison
let prevRow = new Int32Array(64);
let currRow = new Int32Array(64);

function ensureRows(size: number): void {
  if (prevRow.length < size) {
    prevRow = new Int32Array(size * 2);
    currRow = new Int32Array(size * 2);
  }
}

/**
 * Edit distance between a and b, or `maxDist + 1` as soon as it is known
 * to exceed `maxDist`.
 */
function boundedDistance(a: string, b: string, maxDist: number): number {
  let la = a.length;
  let lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;
  // Shorter string along the row
  if (lb > la) { const s = a; a = b; b = s; const n = la; la = lb; lb = n; }

  ensureRows(lb + 1);
  let prev = prevRow;
  let curr = currRow;
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let v = prev[j - 1]! + cost;
      const del = prev[j]! + 1;
      if (del < v) v = del;
      const ins = curr[j - 1]! + 1;
      if (ins < v) v = ins;
      curr[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const t = prev; prev = curr; curr = t;
  }
  return prev[lb]!;
}

export function levenshteinDistance(a: string, b: string): number {
  return boundedDistance(a, b, Math.max(a.length, b.length));
}

export function levenshteinSimilarity(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshteinDistance(a, b) / maxLen;
}

/** Trigrams of a string padded on both sides, with their counts */
function trigramCounts(s: string): Map<string, number> {
  const p = `\u0001\u0001${s}\u0002\u0002`;
  const out = new Map<string, number>();
  for (let i = 0; i + 3 <= p.length; i++) {
    const g = p.slice(i, i + 3);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/**
 * Pairs (i, j) with levenshteinSimilarity(a[i], b[j]) >= threshold, without
 * comparing every pair: two strings within edit distance d share at least
 * max(len) + 2 − 3d padded trigrams, so only the pairs sharing enough
 * trigrams are compared (no pair is missed).
 */
export function similarPairs(
  a: string[],
  b: string[],
  threshold: number,
): { i: number; j: number; similarity: number }[] {
  const postings = new Map<string, { j: number; n: number }[]>();
  b.forEach((s, j) => {
    for (const [g, n] of trigramCounts(s)) {
      const list = postings.get(g);
      if (list) list.push({ j, n });
      else postings.set(g, [{ j, n }]);
    }
  });
  const out: { i: number; j: number; similarity: number }[] = [];
  const common = new Int32Array(b.length);
  const touched: number[] = [];
  a.forEach((sa, i) => {
    if (sa.length === 0) return;
    for (const [g, n] of trigramCounts(sa)) {
      for (const p of postings.get(g) ?? []) {
        if (common[p.j] === 0) touched.push(p.j);
        common[p.j] += Math.min(n, p.n);
      }
    }
    for (const j of touched) {
      const sb = b[j]!;
      const maxLen = Math.max(sa.length, sb.length);
      const maxDist = Math.floor((1 - threshold) * maxLen + 1e-9);
      if (Math.min(sa.length, sb.length) / maxLen >= threshold && common[j]! >= maxLen + 2 - 3 * maxDist) {
        const d = boundedDistance(sa, sb, maxDist);
        if (d <= maxDist) out.push({ i, j, similarity: 1 - d / maxLen });
      }
      common[j] = 0;
    }
    touched.length = 0;
  });
  return out;
}
