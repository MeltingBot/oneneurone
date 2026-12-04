// ─── Analysis Service ────────────────────────────────────────
//
// Generates "impulses" — proactive AI observations about an
// investigation graph. Two sources:
//   1. Algorithmic (no LLM): reads graph metrics from insightsStore
//   2. LLM-powered: sends graph context for deeper analysis

import { getHostAPI } from '../hostAPI.ts';
import { sendMessageNonStreaming, withTaskBudget, ensureModelWindow, getInputCharBudget } from './synapseService.ts';
import { isRemoteEndpoint } from './endpointLocality.ts';
import { buildGraphContext, serializeContextWithin, getScopedElementIds, withoutContextTypes } from './contextBuilderService.ts';
import { getPrompt, getServiceT } from './promptsLibrary.ts';
import { buildContextSystemMessage } from './promptGuardService.ts';
import { repairTruncatedJson } from './extractionService.ts';
import { buildSanitizeMap, sanitizeGraphContext, sanitizeText, desanitizeText, withPseudonymNote } from './sanitizationService.ts';
import { buildDossierIndex } from './graphTools/fromHost.ts';
import { ToolSession } from './graphTools/session.ts';
import { computeSignals, renderSignals } from './graphTools/signals.ts';
import { formatToolAnswer } from './graphDialogueService.ts';
import type { LoopResult } from './graphTools/toolLoop.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import type { SynapseConfig, LLMMessage, Impulse, ImpulseType, SanitizeMap } from '../types/neurone.ts';

// ─── Helpers ────────────────────────────────────────────────

/** Labels of the elements in scope (open tab, filters, query): the graph
 *  metrics are computed by ZN on the whole dossier, keep what is in scope. */
function buildLabelMap(dossierId: string, scope: Set<string> | null): Map<string, string> {
  const elements = getHostAPI().stores.useDossierStore.getState().elements;
  const map = new Map<string, string>();
  for (const e of elements) {
    if ((e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId)
      && (!scope || scope.has(e.id))) {
      map.set(e.id, e.label);
    }
  }
  return map;
}

function makeImpulse(
  dossierId: string,
  type: ImpulseType,
  title: string,
  message: string,
  elementLabels?: string[],
): Impulse {
  return {
    id: getHostAPI().generateUUID(),
    dossierId,
    type,
    source: 'algorithmic',
    title,
    message,
    elementLabels,
    dismissed: false,
    createdAt: new Date(),
  };
}

/** Scope without the elements of the excluded types (null scope = whole dossier). */
function withoutTypes(scope: Set<string> | null, dossierId: string, excludedTypes: string[]): Set<string> | null {
  if (excludedTypes.length === 0) return scope;
  const excluded = new Set(excludedTypes);
  const kept = new Set<string>();
  for (const e of getHostAPI().stores.useDossierStore.getState().elements) {
    if ((e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId)
      && (!scope || scope.has(e.id)) && !excluded.has(e.tags?.[0] ?? '')) kept.add(e.id);
  }
  return kept;
}

// ─── Algorithmic impulses ───────────────────────────────────

export function generateAlgorithmicImpulses(dossierId: string, excludedTypes: string[] = []): Impulse[] {
  const t = getServiceT();
  const insights = getHostAPI().stores.useInsightsStore.getState();
  const scope = withoutTypes(getScopedElementIds(dossierId), dossierId, excludedTypes);
  const labelMap = buildLabelMap(dossierId, scope);
  const impulses: Impulse[] = [];

  // Noeuds isoles -> gap
  for (const id of insights.isolated) {
    const label = labelMap.get(id);
    if (!label) continue;
    impulses.push(makeImpulse(
      dossierId,
      'gap',
      t('algo_isolated_title', { label }),
      t('algo_isolated_msg', { label }),
      [label],
    ));
  }

  // Noms similaires : listes par le panneau Analyse de ZN, pas repris ici

  // Ponts -> suggestion
  for (const id of insights.bridges) {
    const label = labelMap.get(id);
    if (!label) continue;
    impulses.push(makeImpulse(
      dossierId,
      'suggestion',
      t('algo_bridge_title', { label }),
      t('algo_bridge_msg', { label }),
      [label],
    ));
  }

  // Clusters larges -> pattern
  for (const cluster of insights.clusters) {
    if (cluster.size <= 5) continue;
    const labels = cluster.elementIds
      .map((id: any) => labelMap.get(id))
      .filter((l: any): l is string => l != null);
    if (labels.length <= 5) continue;
    const preview = labels.slice(0, 5).join(', ');
    const suffix = labels.length > 5 ? '...' : '';
    impulses.push(makeImpulse(
      dossierId,
      'pattern',
      t('algo_cluster_title', { count: labels.length }),
      t('algo_cluster_msg', { count: labels.length, preview: preview + suffix }),
      labels,
    ));
  }

  // Elements sans date et sans evenements -> gap
  const elements = getHostAPI().stores.useDossierStore.getState().elements.filter(
    (e: any) => (e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId) && !e.isGroup && !e.isAnnotation
      && (!scope || scope.has(e.id)),
  );
  if (elements.length > 0) {
    const undated = elements.filter((e: any) => !e.date && e.events.length === 0);
    const ratio = undated.length / elements.length;
    if (ratio > 0.3) {
      impulses.push(makeImpulse(
        dossierId,
        'gap',
        t('algo_undated_title', { count: undated.length }),
        t('algo_undated_msg', { count: undated.length }),
      ));
    }
  }

  return impulses;
}

// ─── LLM impulses ───────────────────────────────────────────

/**
 * What the LLM analysis sends. The graph context when it fits the model
 * window; otherwise (large dossier) the signals the code computed on the
 * whole dossier, rather than a cut context the model would take as complete.
 */
type AnalysisPlan =
  | { mode: 'context'; messages: LLMMessage[]; contextJson: string; sanitizeMap: SanitizeMap | null }
  | { mode: 'signals'; material: string; signalCount: number; session: ToolSession; sanitizeMap: SanitizeMap | null };

async function planLLMAnalysis(
  config: SynapseConfig,
  dossierId: string,
  excludedTypes: string[],
): Promise<AnalysisPlan> {
  // Construire le contexte — forcer 'browser' pour les petits modeles navigateur
  const isBrowser = config.provider === 'transformersjs';
  const effectiveFormat = isBrowser ? 'browser' as const : config.contextFormat;
  const isCompact = effectiveFormat === 'text';
  const fullContext = withoutContextTypes(buildGraphContext(dossierId, 'query'), excludedTypes);

  const store = useNeuroneStore.getState();
  const shouldSanitize = isRemoteEndpoint(config) && store.sanitizationEnabled;

  let contextToSerialize = fullContext;
  let sanitizeMap: SanitizeMap | null = null;

  if (shouldSanitize) {
    sanitizeMap = buildSanitizeMap(fullContext, store.sanitizationMode);
    contextToSerialize = sanitizeGraphContext(fullContext, sanitizeMap);
  }

  // Charger le prompt d'analyse — compact pour les petits modeles navigateur
  const systemPrompt = withPseudonymNote(getPrompt(isBrowser ? 'analysis-browser' : 'analysis'), sanitizeMap);

  // Le contexte tient dans la fenetre du modele, instructions comprises
  await ensureModelWindow(config);
  const { text: contextJson, trim } = serializeContextWithin(
    contextToSerialize,
    effectiveFormat,
    { ...(isCompact && { fullContext: contextToSerialize }), profile: 'analysis' },
    getInputCharBudget(config, 'analysis', systemPrompt.length + 500),
  );

  if (trim) {
    // Too large: signals computed by the code on the whole dossier. The
    // model gets short ids and figures, never names or property values.
    useNeuroneStore.getState().setContextTrim('analysis', null);
    const index = buildDossierIndex(dossierId);
    const session = new ToolSession(index);
    const signals = computeSignals(index, { excludedTypes });
    const text = renderSignals(signals, index, (id) => session.short('e', id));
    return {
      mode: 'signals',
      material: sanitizeMap ? sanitizeText(text, sanitizeMap) : text,
      signalCount: signals.length,
      session,
      sanitizeMap,
    };
  }

  useNeuroneStore.getState().setContextTrim('analysis', null);
  return {
    mode: 'context',
    contextJson,
    sanitizeMap,
    // Contexte dans un bloc systeme cacheable, avant les instructions
    messages: [
      buildContextSystemMessage(contextJson),
      { role: 'system', content: systemPrompt },
      { role: 'user', content: getServiceT()('algo_user_analyze') },
    ],
  };
}

/**
 * Text of the privacy preview when the analysis will send signals (large
 * dossier); null when it sends the graph context (the usual preview).
 */
export async function signalsPreview(
  config: SynapseConfig,
  dossierId: string,
  excludedTypes: string[] = [],
): Promise<string | null> {
  const plan = await planLLMAnalysis(config, dossierId, excludedTypes);
  return plan.mode === 'signals' ? plan.material : null;
}

/** What the LLM impulses would send (estimate before launch, data only) */
export async function estimateLLMImpulses(
  config: SynapseConfig,
  dossierId: string,
  excludedTypes: string[] = [],
): Promise<{ requests: number; chars: number; sample: string }> {
  const plan = await planLLMAnalysis(config, dossierId, excludedTypes);
  if (plan.mode === 'signals') {
    const promptChars = getPrompt('analysis-signals').length;
    return plan.signalCount === 0
      ? { requests: 0, chars: 0, sample: '' }
      : { requests: 1, chars: plan.material.length + promptChars, sample: plan.material };
  }
  // The graph context block comes first, the instructions after it
  const chars = plan.messages.reduce((n, m) => n + m.content.length, 0);
  return { requests: 1, chars, sample: plan.contextJson };
}

export async function generateLLMImpulses(
  config: SynapseConfig,
  dossierId: string,
  signal?: AbortSignal,
  excludedTypes: string[] = [],
): Promise<Impulse[]> {
  const plan = await planLLMAnalysis(config, dossierId, excludedTypes);

  if (plan.mode === 'signals') {
    // Nothing stood out in the computation: say so rather than show nothing
    if (plan.signalCount === 0) {
      const t = getServiceT();
      return [{
        id: getHostAPI().generateUUID(),
        dossierId,
        type: 'suggestion',
        source: 'llm',
        title: t('signals_none_title'),
        message: t('signals_none_msg'),
        dismissed: false,
        createdAt: new Date(),
      }];
    }
    const response = await sendMessageNonStreaming(
      withTaskBudget(config, 'analysis'),
      [
        { role: 'system', content: getPrompt('analysis-signals') },
        { role: 'user', content: plan.material },
      ],
      signal,
      config.provider !== 'anthropic',
    );
    // The model wrote short ids: the code puts the real names back, and only
    // elements of the signals are kept as the impulse's elements
    const { session } = plan;
    const labelOf = (uuid: string) => session.index.elements.get(uuid)?.label;
    const named = (text: string) => {
      const cited = [...new Set(text.match(/\be\d{1,5}\b/g) ?? [])]
        .map((ref) => ({ ref, uuid: session.uuid(ref) }))
        .filter((c): c is { ref: string; uuid: string } => !!c.uuid)
        .map((c) => ({ ...c, kind: 'e' as const }));
      return formatToolAnswer({ answer: text, cited } as unknown as LoopResult, labelOf);
    };
    return parseLLMImpulses(response, dossierId).map((imp) => ({
      ...imp,
      title: named(plan.sanitizeMap ? desanitizeText(imp.title, plan.sanitizeMap) : imp.title),
      message: named(plan.sanitizeMap ? desanitizeText(imp.message, plan.sanitizeMap) : imp.message),
      elementLabels: imp.elementLabels
        ?.map((r) => session.uuid(r.trim()))
        .filter((u): u is string => !!u)
        .map((u) => labelOf(u)!)
        .filter(Boolean),
    }));
  }

  const response = await sendMessageNonStreaming(
    withTaskBudget(config, 'analysis'),
    plan.messages,
    signal,
    config.provider !== 'anthropic', // jsonMode for non-Anthropic
  );

  let impulses = parseLLMImpulses(response, dossierId);
  const sanitizeMap = plan.sanitizeMap;
  if (sanitizeMap) {
    impulses = impulses.map((imp) => ({
      ...imp,
      title: desanitizeText(imp.title, sanitizeMap),
      message: desanitizeText(imp.message, sanitizeMap),
      elementLabels: imp.elementLabels?.map((l) => desanitizeText(l, sanitizeMap)),
    }));
  }

  return impulses;
}

// ─── Parse LLM response ────────────────────────────────────

interface RawLLMImpulse {
  type?: string;
  title?: string;
  message?: string;
  elementLabels?: string[];
}

const VALID_TYPES = new Set<ImpulseType>(['pattern', 'gap', 'anomaly', 'temporal', 'suggestion']);

function parseLLMImpulses(response: string, dossierId: string): Impulse[] {
  const trimmed = response.trim();
  let raw: RawLLMImpulse[] | null = null;

  // Essai 1 : JSON.parse direct
  raw = tryParseImpulses(trimmed);

  // Essai 2 : extraction depuis un bloc de code
  if (!raw) {
    const codeBlock = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
    if (codeBlock) {
      raw = tryParseImpulses(codeBlock[1]!);
    }
  }

  // Essai 3 : premiere accolade -> derniere accolade
  if (!raw) {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      raw = tryParseImpulses(trimmed.slice(firstBrace, lastBrace + 1));
    }
  }

  // Essai 4 : reponse coupee par le budget de tokens — refermer le JSON
  if (!raw) {
    const start = trimmed.search(/[[{]/);
    if (start !== -1) {
      raw = tryParseImpulses(repairTruncatedJson(trimmed.slice(start)));
      if (raw) console.warn('[neurone] Analysis response was truncated — partial impulses recovered');
    }
  }

  // Fallback : impulse d'avertissement
  if (!raw || raw.length === 0) {
    const t = getServiceT();
    return [{
      id: getHostAPI().generateUUID(),
      dossierId,
      type: 'suggestion',
      source: 'llm',
      title: t('llm_parse_error_title'),
      message: t('llm_parse_error_msg'),
      dismissed: false,
      createdAt: new Date(),
    }];
  }

  const t = getServiceT();
  return raw.map((item) => ({
    id: getHostAPI().generateUUID(),
    dossierId,
    type: VALID_TYPES.has(item.type as ImpulseType) ? (item.type as ImpulseType) : 'suggestion',
    source: 'llm' as const,
    title: item.title ?? t('llm_observation'),
    message: item.message ?? '',
    elementLabels: item.elementLabels,
    dismissed: false,
    createdAt: new Date(),
  }));
}

function tryParseImpulses(text: string): RawLLMImpulse[] | null {
  try {
    const parsed = JSON.parse(text);
    // Format attendu : { impulses: [...] } ou directement [...]
    if (Array.isArray(parsed)) return parsed as RawLLMImpulse[];
    if (parsed && Array.isArray(parsed.impulses)) return parsed.impulses as RawLLMImpulse[];
    return null;
  } catch {
    return null;
  }
}

// ─── Combined analysis ─────────────────────────────────────

export async function analyzeGraph(
  config: SynapseConfig | null,
  dossierId: string,
  signal?: AbortSignal,
): Promise<{ algorithmic: Impulse[]; llm: Impulse[] }> {
  const algorithmic = generateAlgorithmicImpulses(dossierId);

  let llm: Impulse[] = [];
  if (config) {
    try {
      llm = await generateLLMImpulses(config, dossierId, signal);
    } catch (err) {
      console.error('[AnalysisService] LLM analysis failed:', err);
      const t = getServiceT();
      llm = [{
        id: getHostAPI().generateUUID(),
        dossierId,
        type: 'suggestion',
        source: 'llm',
        title: t('llm_failed_title'),
        message: t('llm_failed_msg', { error: err instanceof Error ? err.message : String(err) }),
        dismissed: false,
        createdAt: new Date(),
      }];
    }
  }

  return { algorithmic, llm };
}
