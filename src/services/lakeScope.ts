import { useEffect, useState } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { DOSSIER_LAKE_ID, type LakeAPI, type LakeElementRow, type LakeLinkRow, type LakeReads, type LakeScope } from './graphTools/lakeTools.ts';
import { GraphIndex, type RawElement, type RawLink } from './graphTools/graphIndex.ts';
import { dossierReads, DOSSIER_LAKE_NAME } from './graphDialogueService.ts';
import type { ExtractionSource } from '../types/neurone.ts';

// ─── The rows Impulsions and Extraction work on in the DataLake shown ──
//
// ZN (api.datalake contract 8) gives the scope: the rows picked, else those
// its views put forward (a query's answer, the temporal window), else the
// whole DataLake when it is small. Read here with their links among them.

/** Contract of `api.datalake` giving the scope of the DataLake shown */
export const LAKE_SCOPE_CONTRACT = 8;
/** Rows at most the impulses compute their signals on */
export const IMPULSE_LAKE_ROWS = 2000;
/** Rows at most an extraction reads (their text goes to the model) */
export const EXTRACTION_LAKE_ROWS = 200;
/** Links among the rows read at most */
const LINKS_READ = 20_000;

/** `api.datalake` when it gives the scope (contract 8), else null */
export function lakeScopeAPI(): LakeAPI | null {
  let api: LakeAPI | undefined;
  try { api = getHostAPI().datalake; } catch { return null; }
  if (!api || (api.version ?? 0) < LAKE_SCOPE_CONTRACT || typeof api.scope !== 'function' || typeof api.onScopeChange !== 'function'
    || typeof api.get !== 'function' || typeof api.referential !== 'function') return null;
  return api;
}

/**
 * The scope of the DataLake shown in the open dossier, `limit` rows at most,
 * kept up to date; null when no DataLake is shown (the graph is), or when ZN
 * does not give it.
 */
export function useLakeScope(dossierId: string, limit: number): LakeScope | null {
  const [scope, setScope] = useState<LakeScope | null>(null);
  useEffect(() => {
    const api = lakeScopeAPI();
    if (!api) {
      setScope(null);
      return;
    }
    let alive = true;
    let seq = 0;
    const read = () => {
      const n = ++seq;
      api.scope!(dossierId, { limit }).then(
        (s) => { if (alive && n === seq) setScope(s); },
        (err: unknown) => {
          console.warn('[OneNeurone] datalake.scope', err);
          if (alive && n === seq) setScope(null);
        },
      );
    };
    read();
    const stop = api.onScopeChange!(dossierId, read);
    return () => {
      alive = false;
      stop();
    };
  }, [dossierId, limit]);
  return scope;
}

/** The rows of a scope with the links among them */
export interface LakeGraph {
  /** 'dossier' or the referential's id */
  lake: string;
  lakeName: string;
  scope: LakeScope;
  rows: LakeElementRow[];
  links: LakeLinkRow[];
  /** More links among the rows than read */
  linksTruncated: boolean;
}

/** Reads the rows of `scope` and, with `withLinks`, the links among them. */
export async function readLakeGraph(dossierId: string, scope: LakeScope, withLinks: boolean): Promise<LakeGraph> {
  const api = lakeScopeAPI();
  if (!api) throw new Error('api.datalake: contract 8 needed');
  const lake = scope.referential ?? DOSSIER_LAKE_ID;
  const reads: LakeReads = scope.referential === null ? dossierReads(api, dossierId) : api.referential!(dossierId, scope.referential);
  const lakeName = scope.referential === null
    ? DOSSIER_LAKE_NAME
    : (await api.referentials?.(dossierId).catch(() => []))?.find((r) => r.id === scope.referential)?.name ?? scope.referential;
  const rows = (await reads.get(scope.ids, { in: 'elements' }))
    .filter((r): r is LakeElementRow => r !== null && !('fromId' in r));
  const among = withLinks && typeof reads.linksAmong === 'function' && rows.length > 1
    ? await reads.linksAmong(rows.map((r) => r.id), { limit: LINKS_READ })
    : { links: [], truncated: false };
  return { lake, lakeName, scope, rows, links: among.links, linksTruncated: among.truncated };
}

const valueText = (v: unknown): string => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/**
 * The rows as an extraction source: one text per row (label, type, source,
 * properties, notes), cited by its DataLake and label. No graph element
 * comes from it: the entities accepted are linked to none.
 */
export function lakeExtractionSource(g: LakeGraph): ExtractionSource {
  return {
    elementIds: [],
    perRow: true,
    texts: g.rows.map((r) => ({
      elementLabel: r.label,
      reference: `${g.lakeName} · ${r.label}`,
      content: [
        r.label,
        r.kind ? `Type : ${r.kind}` : '',
        r.source ? `Source : ${r.source}` : '',
        ...Object.entries(r.properties ?? {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k} : ${valueText(v)}`),
        r.notes ?? '',
      ].filter(Boolean).join('\n'),
    })),
  };
}

/** The rows and their links as a graph index, a row's kind as its type (for the signals). */
export function lakeIndex(g: LakeGraph): GraphIndex {
  const props = (p: Record<string, unknown> | undefined) => Object.entries(p ?? {}).map(([key, value]) => ({ key, value }));
  const elements: RawElement[] = g.rows.map((r) => ({
    id: r.id,
    label: r.label,
    tags: r.kind ? [r.kind] : [],
    properties: props(r.properties),
    ...(r.notes && { notes: r.notes }),
    ...(r.source && { source: r.source }),
    date: typeof r.t === 'number' ? new Date(r.t) : null,
    geo: r.geo ? { lat: r.geo.lat, lng: r.geo.lng } : null,
  }));
  const kept = new Set(elements.map((e) => e.id));
  const links: RawLink[] = g.links.filter((l) => kept.has(l.fromId) && kept.has(l.toId)).map((l) => ({
    id: l.id,
    fromId: l.fromId,
    toId: l.toId,
    ...((l.label || l.type) && { label: l.label || l.type }),
    properties: props(l.properties),
    date: typeof l.at === 'number' ? new Date(l.at) : null,
  }));
  const typeNames = [...new Set(g.rows.map((r) => r.kind).filter((k): k is string => !!k))];
  return new GraphIndex({ elements, links, typeNames });
}
