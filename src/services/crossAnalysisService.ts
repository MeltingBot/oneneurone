// ─── Cross-Analysis Service ─────────────────────────────────
//
// Orchestrates cross-investigation analysis:
//   1. Algorithmic: label similarity, shared identifiers and tags, temporal
//      proximity, entities linked to the same entities across dossiers
//   2. LLM: deeper pattern detection via prompt, from the data and the
//      computed signals
//
// Reads ZN data via Dexie repositories (no store dependency).

import { getHostAPI } from '../hostAPI.ts';
import { sendMessageNonStreaming, withTaskBudget, ensureModelWindow, getInputCharBudget } from './synapseService.ts';
import { buildCrossMaterial, crossRefsToLabels } from './crossMaterial.ts';
import type { CrossMaterial } from './crossMaterial.ts';
import { isRemoteEndpoint } from './endpointLocality.ts';
import { getPrompt, getServiceT } from './promptsLibrary.ts';
import { wrapGraphData, neutralizeInjection } from './promptGuardService.ts';
import { fmtProps } from './contextBuilderService.ts';
import { buildSanitizeMap, sanitizeText, desanitizeText, withPseudonymNote } from './sanitizationService.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { buildGraphContext } from './contextBuilderService.ts';
import { buildIdentityIndex, nameKey, resolveSameEntities, sharedNeighbours } from './crossIdentity.ts';
import { checkPatterns } from './crossPatternChecks.ts';
import type { IdentityIndex, SameEntity, SharedNeighboursSignal } from './crossIdentity.ts';
import {
  buildCrossContext,
  formatAlgorithmicMatches,
} from './crossContextBuilder.ts';
import type { DossierData } from './crossContextBuilder.ts';
import type {
  SynapseConfig,
  LLMMessage,
  CrossEntityMatch,
  CrossPattern,
  CrossPatternType,
  CrossAnalysisResult,
  MatchedEntity,
} from '../types/neurone.ts';

export type CrossAnalysisPhase = 'loading' | 'algorithmic' | 'llm' | 'complete';

// Non-generic tags to exclude from tag matching
const GENERIC_TAGS = new Set([
  'personne', 'person', 'organisation', 'organization', 'lieu', 'place',
  'evenement', 'event', 'document', 'vehicule', 'vehicle', 'objet', 'object',
  'source:neurone', 'source:import',
]);

// ─── Levenshtein (shared utility) ────────────────────────────

import { similarPairs } from '../utils/levenshtein.ts';

// ─── Algorithmic matching ───────────────────────────────────

const LABEL_MATCH_THRESHOLD = 0.7;
const MAX_LABEL_MATCHES = 1000;

/** Similarity from which a name match sharing an identifier is the same entity */
const SAME_ENTITY_SIMILARITY = 0.9;

function matchByLabels(dossiersData: DossierData[], identity: IdentityIndex): { matches: CrossEntityMatch[]; same: Map<string, SameEntity> } {
  const matches: CrossEntityMatch[] = [];
  const seen = new Set<string>();

  // Names as compared (word order, "@" and legal forms aside), once per element
  const prepared = dossiersData.map((inv) => ({
    inv,
    elements: inv.elements
      .filter((e) => !e.isGroup && !e.isAnnotation && e.label.length >= 3)
      .map((e) => ({ el: e, key: nameKey(e.label) })),
  }));

  for (let i = 0; i < prepared.length; i++) {
    const { inv: invA, elements: elementsA } = prepared[i]!;

    for (let j = i + 1; j < prepared.length; j++) {
      const { inv: invB, elements: elementsB } = prepared[j]!;

      // Only the pairs that can reach the threshold are compared
      const pairs = similarPairs(
        elementsA.map((x) => x.key),
        elementsB.map((x) => x.key),
        LABEL_MATCH_THRESHOLD,
      );
      for (const { i: ia, j: jb, similarity: sim } of pairs) {
        const { el: a } = elementsA[ia]!;
        const { el: b } = elementsB[jb]!;
        const key = [a.id, b.id].sort().join(':');
        if (seen.has(key)) continue;
        seen.add(key);

        matches.push({
          id: getHostAPI().generateUUID(),
          type: 'label',
          entities: [
            makeMatchedEntity(a, invA),
            makeMatchedEntity(b, invB),
          ],
          matchKey: 'label',
          matchValue: a.label === b.label ? a.label.toLowerCase() : `${a.label} / ${b.label}`,
          similarity: sim,
          dismissed: false,
        });
      }
    }
  }

  // Close names that the data shows to be the same entity on both sides
  const side = (e: MatchedEntity) => ({ dossierId: e.dossierId, elementId: e.elementId });
  const same = resolveSameEntities(
    dossiersData,
    matches.filter((m) => m.similarity >= SAME_ENTITY_SIMILARITY)
      .map((m) => ({ a: side(m.entities[0]!), b: side(m.entities[1]!), similarity: m.similarity })),
    identity,
  );
  for (const m of matches) {
    const found = same.get(`${m.entities[0]!.elementId}|${m.entities[1]!.elementId}`);
    if (found) {
      m.sameEntity = found.level;
      m.corroboratedBy = found.reasons;
    }
  }

  // Large dossiers with many namesakes give thousands of pairs: probable
  // same entities first, then possible ones, then the closest names
  if (matches.length > MAX_LABEL_MATCHES) {
    const rank = (m: CrossEntityMatch) => (m.sameEntity === 'probable' ? 2 : m.sameEntity === 'possible' ? 1 : 0);
    matches.sort((x, y) => rank(y) - rank(x) || y.similarity - x.similarity);
    matches.length = MAX_LABEL_MATCHES;
  }

  return { matches, same };
}

/** Identifier values found in several dossiers (see crossIdentity.ts) */
function matchByProperties(dossiersData: DossierData[], identity: IdentityIndex): CrossEntityMatch[] {
  const byId = new Map(dossiersData.map((d) => [d.dossier.id, d]));
  const matches: CrossEntityMatch[] = [];
  for (const v of identity.shared.values()) {
    const entities: MatchedEntity[] = [];
    for (const [dossierId, ids] of v.holders) {
      const inv = byId.get(dossierId)!;
      const els = new Map(inv.elements.map((e) => [e.id, e]));
      for (const id of ids) {
        const el = els.get(id);
        if (el) entities.push(makeMatchedEntity(el, inv));
      }
    }
    matches.push({
      id: getHostAPI().generateUUID(),
      type: 'property',
      entities,
      matchKey: v.key,
      matchValue: v.value,
      similarity: 1,
      dismissed: false,
    });
  }
  return matches;
}

function matchByTags(dossiersData: DossierData[]): CrossEntityMatch[] {
  const matches: CrossEntityMatch[] = [];

  // Build tag index: tag → entities from different investigations
  const tagIndex = new Map<string, MatchedEntity[]>();

  for (const inv of dossiersData) {
    for (const el of inv.elements) {
      if (el.isGroup || el.isAnnotation) continue;
      for (const tag of el.tags) {
        const normalizedTag = tag.toLowerCase().trim();
        if (GENERIC_TAGS.has(normalizedTag)) continue;
        if (normalizedTag.length < 3) continue;

        if (!tagIndex.has(normalizedTag)) {
          tagIndex.set(normalizedTag, []);
        }
        tagIndex.get(normalizedTag)!.push(makeMatchedEntity(el, inv));
      }
    }
  }

  for (const [tag, entities] of tagIndex) {
    const invIds = new Set(entities.map((e) => e.dossierId));
    if (invIds.size < 2) continue;

    matches.push({
      id: getHostAPI().generateUUID(),
      type: 'tag',
      entities,
      matchKey: 'tag',
      matchValue: tag,
      similarity: 1,
      dismissed: false,
    });
  }

  return matches;
}

function matchByTemporalProximity(dossiersData: DossierData[]): CrossPattern[] {
  const patterns: CrossPattern[] = [];
  const DAY_MS = 86400000;
  const THRESHOLD_DAYS = 7;

  // Collect dated events per investigation
  interface DatedEvent {
    date: Date;
    label: string;
    dossierId: string;
    dossierName: string;
  }

  const allEvents: DatedEvent[] = [];

  for (const inv of dossiersData) {
    for (const el of inv.elements) {
      if (el.isGroup || el.isAnnotation) continue;
      for (const ev of el.events) {
        allEvents.push({
          date: ev.date,
          label: `${el.label}: ${ev.label}`,
          dossierId: inv.dossier.id,
          dossierName: inv.dossier.name,
        });
      }
      if (el.date) {
        allEvents.push({
          date: el.date,
          label: el.label,
          dossierId: inv.dossier.id,
          dossierName: inv.dossier.name,
        });
      }
    }
  }

  // Sort by date
  allEvents.sort((a, b) => a.date.getTime() - b.date.getTime());

  // Find temporal clusters across investigations
  const seen = new Set<string>();
  // One pattern per pair of dossiers: once each pair has one, nothing is left to find
  const pairCount = (dossiersData.length * (dossiersData.length - 1)) / 2;
  for (let i = 0; i < allEvents.length && seen.size < pairCount; i++) {
    const a = allEvents[i]!;
    for (let j = i + 1; j < allEvents.length; j++) {
      const b = allEvents[j]!;
      const diffDays = Math.abs(b.date.getTime() - a.date.getTime()) / DAY_MS;
      if (diffDays > THRESHOLD_DAYS) break;
      if (a.dossierId === b.dossierId) continue;

      const key = [a.dossierId, b.dossierId].sort().join(':');
      if (seen.has(key)) continue;
      seen.add(key);

      patterns.push({
        id: getHostAPI().generateUUID(),
        type: 'temporal_correlation',
        title: `Proximite temporelle (${Math.round(diffDays)}j)`,
        description: `"${a.label}" et "${b.label}" se produisent a ${Math.round(diffDays)} jours d'intervalle.`,
        involvedDossiers: [
          { dossierId: a.dossierId, dossierName: a.dossierName, relevantLabels: [a.label] },
          { dossierId: b.dossierId, dossierName: b.dossierName, relevantLabels: [b.label] },
        ],
        source: 'algorithmic',
        dismissed: false,
      });
    }
  }

  return patterns;
}

function makeMatchedEntity(
  el: { id: string; label: string; tags: string[] },
  inv: DossierData,
): MatchedEntity {
  return {
    dossierId: inv.dossier.id,
    dossierName: inv.dossier.name,
    elementId: el.id,
    label: el.label,
    tags: el.tags,
  };
}

// ─── LLM cross-analysis ────────────────────────────────────

const VALID_PATTERN_TYPES = new Set<CrossPatternType>([
  'common_modop', 'structural_parallel', 'temporal_correlation',
  'common_target', 'shared_network',
]);

interface CrossRequest {
  systemPrompt: string;
  /** Data as sent (pseudonymized when it applies), without instructions */
  data: string;
  sanitizeMap: ReturnType<typeof buildSanitizeMap> | null;
  material: CrossMaterial | null;
}

async function prepareCrossRequest(
  config: SynapseConfig,
  dossiersData: DossierData[],
  algo: CrossAlgo,
): Promise<CrossRequest> {
  const algoMatches = algo.matches;
  // The data fits the model window: in full, compact, or as a computed
  // material when the dossiers are too large
  await ensureModelWindow(config);
  const budget = getInputCharBudget(config, 'crossAnalysis', getPrompt('cross-analysis').length + 200);
  let signalsStr = formatSignals(algo.signals, dossiersData);
  let algoMatchesStr = formatAlgorithmicMatches(algoMatches, Math.floor(budget / 4));
  const dataBudget = budget - signalsStr.length - algoMatchesStr.length - 200;
  let material: CrossMaterial | null = null;
  let crossContext = buildCrossContext(dossiersData, dataBudget) ?? '';
  if (!crossContext) {
    // The elements of the signals first: their cards back what the signals say
    const first = new Map<string, string[]>();
    for (const s of algo.signals) {
      for (const side of [s.a, s.b]) first.set(side.dossierId, [...(first.get(side.dossierId) ?? []), side.elementId]);
    }
    material = buildCrossMaterial(dossiersData, algoMatches, dataBudget, first);
    crossContext = material.text;
  }

  const store = useNeuroneStore.getState();
  const shouldSanitize = isRemoteEndpoint(config) && store.sanitizationEnabled;
  let sanitizeMap: ReturnType<typeof buildSanitizeMap> | null = null;

  if (shouldSanitize) {
    // Build map from a synthetic context using all investigation elements
    // We use the first investigation's full context as basis, but build map from all labels
    const firstInvId = dossiersData[0]?.dossier.id;
    if (firstInvId) {
      const ctx = buildGraphContext(firstInvId);
      // Merge all investigation element labels into a combined context for map building
      const allElements = dossiersData.flatMap((inv) =>
        inv.elements
          .filter((e: any) => !e.isGroup && !e.isAnnotation)
          .map((e: any) => ({
            id: e.id.slice(-6),
            label: e.label,
            tags: e.tags ?? [],
            properties: fmtProps(e.properties ?? []),
            confidence: null,
            source: '',
            date: null,
            dateRange: null,
            notes: '',
            events: [],
            extractedTexts: [],
          })),
      );
      const syntheticCtx = { ...ctx, elements: allElements, links: [], tokenEstimate: 0 };
      sanitizeMap = buildSanitizeMap(syntheticCtx, store.sanitizationMode);
      crossContext = sanitizeText(crossContext, sanitizeMap);
      algoMatchesStr = sanitizeText(algoMatchesStr, sanitizeMap);
      signalsStr = sanitizeText(signalsStr, sanitizeMap);
    }
  }

  const systemPrompt = withPseudonymNote(getPrompt('cross-analysis'), sanitizeMap);
  const combinedData = `${crossContext}\n\n## Signaux calcules entre enquetes\n\n${signalsStr}\n\n## Correspondances algorithmiques\n\n${algoMatchesStr}`;

  return { systemPrompt, data: combinedData, sanitizeMap, material };
}

async function runLLMCrossAnalysis(
  config: SynapseConfig,
  dossiersData: DossierData[],
  algo: CrossAlgo,
  signal?: AbortSignal,
): Promise<CrossPattern[]> {
  const { systemPrompt, data: combinedData, sanitizeMap, material } =
    await prepareCrossRequest(config, dossiersData, algo);

  const messages: LLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: wrapGraphData(neutralizeInjection(combinedData)) + '\n\nAnalyse les enquetes et retourne tes observations en JSON.' },
  ];

  const response = await sendMessageNonStreaming(
    withTaskBudget(config, 'crossAnalysis'),
    messages,
    signal,
    config.provider !== 'anthropic',
  );

  let patterns = parseLLMPatterns(response, dossiersData);

  if (sanitizeMap) {
    patterns = patterns.map((p) => ({
      ...p,
      title: desanitizeText(p.title, sanitizeMap!),
      description: desanitizeText(p.description, sanitizeMap!),
      involvedDossiers: p.involvedDossiers.map((inv) => ({
        ...inv,
        relevantLabels: inv.relevantLabels.map((l) => desanitizeText(l, sanitizeMap!)),
      })),
    }));
  }

  if (material) {
    const sessions = material.sessions;
    const clean = (t: string) => crossRefsToLabels(t, sessions);
    patterns = patterns.map((p) => ({
      ...p,
      title: clean(p.title),
      description: clean(p.description),
      involvedDossiers: p.involvedDossiers.map((inv) => ({
        ...inv,
        relevantLabels: inv.relevantLabels.map(clean),
      })),
    }));
  }

  return patterns;
}

interface RawLLMPattern {
  type?: string;
  title?: string;
  description?: string;
  investigations?: {
    investigationId?: string;
    investigationName?: string;
    relevantLabels?: string[];
  }[];
}

function parseLLMPatterns(
  response: string,
  dossiersData: DossierData[],
): CrossPattern[] {
  const trimmed = response.trim();
  let raw: RawLLMPattern[] | null = null;

  // Try direct parse
  raw = tryParsePatterns(trimmed);

  // Try code block
  if (!raw) {
    const codeBlock = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (codeBlock) {
      raw = tryParsePatterns(codeBlock[1]!);
    }
  }

  // Try brace extraction
  if (!raw) {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      raw = tryParsePatterns(trimmed.slice(firstBrace, lastBrace + 1));
    }
  }

  // Try truncated JSON repair (finish_reason: "length")
  if (!raw) {
    raw = repairTruncatedPatterns(trimmed);
    if (raw) {
      console.warn('[CrossAnalysis] Repaired truncated JSON, recovered', raw.length, 'patterns');
    }
  }

  if (!raw || raw.length === 0) return [];

  const invNameMap = new Map(dossiersData.map((d) => [d.dossier.id, d.dossier.name]));

  return raw
    .filter((item) => item.title && item.description)
    .map((item) => ({
      id: getHostAPI().generateUUID(),
      type: VALID_PATTERN_TYPES.has(item.type as CrossPatternType)
        ? (item.type as CrossPatternType)
        : 'common_modop',
      title: item.title!,
      description: item.description!,
      involvedDossiers: (item.investigations ?? []).map((inv) => ({
        dossierId: inv.investigationId ?? '',
        dossierName: inv.investigationName ?? invNameMap.get(inv.investigationId ?? '') ?? '',
        relevantLabels: inv.relevantLabels ?? [],
      })),
      source: 'llm' as const,
      dismissed: false,
    }));
}

function tryParsePatterns(text: string): RawLLMPattern[] | null {
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed as RawLLMPattern[];
    if (parsed && Array.isArray(parsed.patterns)) return parsed.patterns as RawLLMPattern[];
    return null;
  } catch {
    return null;
  }
}

/** Recover complete patterns from truncated JSON (token limit reached). */
function repairTruncatedPatterns(text: string): RawLLMPattern[] | null {
  let pos = text.length;
  for (let attempts = 0; attempts < 10; attempts++) {
    const lastBrace = text.lastIndexOf('}', pos - 1);
    if (lastBrace <= 0) return null;
    const truncated = text.slice(0, lastBrace + 1);
    const result = tryParsePatterns(truncated + ']}');
    if (result) return result;
    pos = lastBrace;
  }
  return null;
}

// ─── Orchestration ──────────────────────────────────────────

async function loadCrossData(dossierIds: string[]): Promise<DossierData[]> {
  const { elementRepository, linkRepository, dossierRepository } = getHostAPI().repositories;
  const out: DossierData[] = [];
  for (const id of dossierIds) {
    const [inv, elements, links] = await Promise.all([
      dossierRepository.getById(id),
      elementRepository.getByDossier(id),
      linkRepository.getByDossier(id),
    ]);
    if (!inv) continue;
    out.push({
      dossier: {
        id: inv.id,
        name: inv.name,
        description: inv.description ?? '',
        tags: inv.tags ?? [],
      },
      elements,
      links,
    });
  }
  return out;
}

interface CrossAlgo {
  matches: CrossEntityMatch[];
  patterns: CrossPattern[];
  /** Elements linked to the same entities across dossiers, strongest first */
  signals: SharedNeighboursSignal[];
}

function crossAlgorithmic(dossiersData: DossierData[]): CrossAlgo {
  const identity = buildIdentityIndex(dossiersData);
  const labels = matchByLabels(dossiersData, identity);
  const signals = sharedNeighbours(dossiersData, labels.same);
  return {
    matches: [...labels.matches, ...matchByProperties(dossiersData, identity), ...matchByTags(dossiersData)],
    patterns: [...signals.map((s) => signalPattern(s, dossiersData)), ...matchByTemporalProximity(dossiersData)],
    signals,
  };
}

const SIGNAL_NAMES_SHOWN = 8;

function signalPattern(s: SharedNeighboursSignal, dossiersData: DossierData[]): CrossPattern {
  const t = getServiceT();
  const name = (id: string) => dossiersData.find((d) => d.dossier.id === id)?.dossier.name ?? '';
  const shown = s.common.slice(0, SIGNAL_NAMES_SHOWN);
  return {
    id: getHostAPI().generateUUID(),
    type: 'shared_network',
    title: t('cross_signal_neighbours_title', { a: s.a.label, b: s.b.label, count: s.common.length }),
    description: t('cross_signal_neighbours_desc', {
      count: s.common.length,
      a: s.a.label, da: name(s.a.dossierId), degA: s.a.degree,
      b: s.b.label, db: name(s.b.dossierId), degB: s.b.degree,
      keys: s.keys.join(', ') || t('cross_signal_by_links'),
      names: shown.join(', ') + (s.common.length > shown.length ? ` (+${s.common.length - shown.length})` : ''),
    }),
    involvedDossiers: [
      { dossierId: s.a.dossierId, dossierName: name(s.a.dossierId), relevantLabels: [s.a.label, ...shown] },
      { dossierId: s.b.dossierId, dossierName: name(s.b.dossierId), relevantLabels: [s.b.label, ...shown] },
    ],
    source: 'algorithmic',
    dismissed: false,
  };
}

/** The signals as data for the model (French, as the rest of the data) */
function formatSignals(signals: SharedNeighboursSignal[], dossiersData: DossierData[]): string {
  if (signals.length === 0) return 'Aucun element relie aux memes entites dans plusieurs enquetes.';
  const name = (id: string) => dossiersData.find((d) => d.dossier.id === id)?.dossier.name ?? '';
  return signals.map((s) => {
    const shown = s.common.slice(0, SIGNAL_NAMES_SHOWN);
    return `- ${s.a.label} (enquete ${name(s.a.dossierId)}, ${s.a.degree} liens) et ${s.b.label} (enquete ${name(s.b.dossierId)}, ${s.b.degree} liens) `
      + `sont relies aux memes ${s.common.length} entites presentes dans les deux enquetes (reconnues par : ${s.keys.join(', ') || 'leurs liens'}) : `
      + shown.join(', ') + (s.common.length > shown.length ? ` et ${s.common.length - shown.length} autres` : '');
  }).join('\n');
}

// The preview loads and compares the dossiers; the run that follows it
// reuses that work instead of doing it again (a few seconds on large ones)
let lastPrepared: {
  key: string;
  at: number;
  dossiersData: DossierData[];
  algo: ReturnType<typeof crossAlgorithmic>;
} | null = null;

function takeCached(dossierIds: string[]) {
  const c = lastPrepared;
  lastPrepared = null;
  return c && c.key === [...dossierIds].sort().join('|') && Date.now() - c.at < 10 * 60_000 ? c : null;
}

/** Drops the work of a preview the user cancelled */
export function forgetCrossPreview(): void {
  lastPrepared = null;
}

/**
 * What the cross-analysis would send to the model, data only (pseudonymized
 * when it applies): shown before sending to a remote endpoint.
 */
export async function crossAnalysisPreview(config: SynapseConfig, dossierIds: string[]): Promise<string> {
  const dossiersData = await loadCrossData(dossierIds);
  const algo = crossAlgorithmic(dossiersData);
  lastPrepared = { key: [...dossierIds].sort().join('|'), at: Date.now(), dossiersData, algo };
  return (await prepareCrossRequest(config, dossiersData, algo)).data;
}

export async function runCrossAnalysis(
  config: SynapseConfig | null,
  dossierIds: string[],
  signal?: AbortSignal,
  onProgress?: (phase: CrossAnalysisPhase) => void,
): Promise<CrossAnalysisResult> {
  const resultId = getHostAPI().generateUUID();

  onProgress?.('loading');
  const cached = takeCached(dossierIds);
  const dossiersData = cached?.dossiersData ?? await loadCrossData(dossierIds);
  const dossierNames = dossiersData.map((d) => d.dossier.name);

  if (dossiersData.length < 2) {
    return {
      id: resultId,
      dossierIds,
      dossierNames,
      createdAt: new Date(),
      entityMatches: [],
      patterns: [],
      status: 'error',
      error: getServiceT()('cross_invalid_selection'),
    };
  }

  onProgress?.('algorithmic');

  // Phase 1: Algorithmic
  const algo = cached?.algo ?? crossAlgorithmic(dossiersData);
  const allEntityMatches = algo.matches;
  const allPatterns: CrossPattern[] = [...algo.patterns];

  if (!config) {
    onProgress?.('complete');
    return {
      id: resultId,
      dossierIds,
      dossierNames,
      createdAt: new Date(),
      entityMatches: allEntityMatches,
      patterns: allPatterns,
      status: 'algorithmic',
    };
  }

  onProgress?.('llm');

  // Phase 2: LLM
  try {
    const llmPatterns = await runLLMCrossAnalysis(
      config,
      dossiersData,
      algo,
      signal,
    );
    // What the code can verify in them (see crossPatternChecks.ts)
    const checked = checkPatterns(llmPatterns, dossiersData);
    allPatterns.push(...checked.patterns);

    onProgress?.('complete');

    return {
      id: resultId,
      dossierIds,
      dossierNames,
      createdAt: new Date(),
      entityMatches: allEntityMatches,
      patterns: allPatterns,
      status: 'complete',
      ...(checked.discarded > 0 && { discardedPatterns: checked.discarded }),
    };
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;

    console.error('[CrossAnalysis] LLM analysis failed:', err);
    return {
      id: resultId,
      dossierIds,
      dossierNames,
      createdAt: new Date(),
      entityMatches: allEntityMatches,
      patterns: allPatterns,
      status: 'algorithmic',
      error: getServiceT()('cross_llm_failed_msg', { error: err instanceof Error ? err.message : String(err) }),
    };
  }
}
