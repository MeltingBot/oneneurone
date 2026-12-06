// ─── Impulse List ──────────────────────────────────────────
//
// Main component for the Impulses tab in the Cortex panel.
// Generates algorithmic + LLM impulses on user action.
// Includes coherence analysis (quick / full).

import { useState, useRef, useCallback, useMemo } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useQueryScope } from '../hooks/useQueryScope.ts';
import { Zap, Loader2, Eye, EyeOff, ShieldCheck, Trash2, Square, ChevronDown, ChevronRight, Clipboard, Check, AlertCircle, X } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { ImpulseCard } from './ImpulseCard.tsx';
import { AnomalyCard } from './AnomalyCard.tsx';
import { ContextPreview } from './ContextPreview.tsx';
import { generateAlgorithmicImpulses, generateLLMImpulses, estimateLLMImpulses, analyzeLake, lakeAlgorithmicImpulses, generateLakeLLMImpulses, lakeSignalsMaterial, type LakeAnalysis } from '../services/analysisService.ts';
import { useLakeScope, readLakeGraph, IMPULSE_LAKE_ROWS } from '../services/lakeScope.ts';
import { DOSSIER_LAKE_ID } from '../services/graphTools/lakeTools.ts';
import { CHARS_PER_TOKEN } from '../services/synapseService.ts';
import { runQuickCoherence, runFullCoherence, estimateCoherenceSteps } from '../services/coherenceService.ts';
import { AdvancedAnalysisDialog } from './AdvancedAnalysisDialog.tsx';
import { isRemoteEndpoint } from '../services/endpointLocality.ts';
import { saveImpulses } from '../db/neuroneDb.ts';
import { getHostAPI } from '../hostAPI.ts';
import { isAbortError, errorMessage } from '../services/providerError.ts';
import type { Impulse, ImpulseType, Anomaly, CoherencePhase, LLMStepFailure, AdvancedAnalysisOptions } from '../types/neurone.ts';

const TYPE_ORDER: Record<ImpulseType, number> = {
  anomaly: 0,
  gap: 1,
  pattern: 2,
  temporal: 3,
  suggestion: 4,
};

const DEDUCTION_FRAMES: Record<ImpulseType, string> = {
  anomaly: 'Analyse cette anomalie et raisonne : quelles hypotheses peuvent expliquer cette situation ? Quelles verifications mener en priorite ?',
  gap: 'Cette lacune peut-elle etre significative pour l\'enquete ? Quelles informations manquantes seraient les plus utiles a rechercher ?',
  pattern: 'Que revele ce pattern structurel ? Quelles hypotheses peut-on formuler sur les relations entre ces entites ?',
  temporal: 'Analyse ce pattern temporel : quelles correlations ou sequences significatives peut-on identifier ? Y a-t-il des periodes suspectes ?',
  suggestion: 'Explore cette piste d\'investigation : quels elements du graphe corroborent ou contredisent cette observation ? Quelles prochaines etapes recommandes-tu ?',
};

const PHASE_LABELS: Record<CoherencePhase, string> = {
  idle: '',
  temporal: 'coherence_phase_temporal',
  graph: 'coherence_phase_graph',
  duplicates: 'coherence_phase_duplicates',
  'llm-factual': 'coherence_phase_factual',
  'llm-duplicates': 'coherence_phase_llm_duplicates',
  'llm-synthesis': 'coherence_phase_synthesis',
  'llm-impulses': 'coherence_phase_llm_impulses',
  complete: 'coherence_phase_complete',
};

function sortImpulses(impulses: Impulse[]): Impulse[] {
  return [...impulses].sort((a, b) => {
    // Non-dismissed first
    if (a.dismissed !== b.dismissed) return a.dismissed ? 1 : -1;
    // Then by type priority
    const typeDiff = TYPE_ORDER[a.type] - TYPE_ORDER[b.type];
    if (typeDiff !== 0) return typeDiff;
    // Then by date desc
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
}

function formatTimeAgo(date: Date, t: (k: string) => string): string {
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return t('coherence_just_now');
  if (diffMin < 60) return `${diffMin}min`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH}h`;
  return `${Math.floor(diffH / 24)}j`;
}

interface ImpulseListProps {
  dossierId: string;
}

export function ImpulseList({ dossierId }: ImpulseListProps) {
  const { t } = useTranslation('neurone');
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const cloudPreviewEnabled = useNeuroneStore((s) => s.cloudPreviewEnabled);
  // In the DataLake shown: its rows picked or put forward (contract 8), its own impulses
  const lakeScope = useLakeScope(dossierId, IMPULSE_LAKE_ROWS);
  const lakeId = lakeScope ? lakeScope.referential ?? DOSSIER_LAKE_ID : null;
  const storedImpulses = useNeuroneStore((s) => s.impulses);
  const impulses = useMemo(() => storedImpulses.filter((i) => (i.lake ?? null) === lakeId), [storedImpulses, lakeId]);
  const impulseLoading = useNeuroneStore((s) => s.impulseLoading);
  const setImpulses = useNeuroneStore((s) => s.setImpulses);
  const dismissImpulse = useNeuroneStore((s) => s.dismissImpulse);
  const setImpulseLoading = useNeuroneStore((s) => s.setImpulseLoading);
  const setCortexTab = useNeuroneStore((s) => s.setCortexTab);
  const setPendingPrompt = useNeuroneStore((s) => s.setPendingPrompt);
  const setPendingDeductionContext = useNeuroneStore((s) => s.setPendingDeductionContext);

  // The coherence checks read the graph: none in the DataLake
  const graphCoherence = useNeuroneStore((s) => s.coherenceReport);
  const coherenceReport = lakeId ? null : graphCoherence;
  const coherenceLoading = useNeuroneStore((s) => s.coherenceLoading);
  const coherencePhase = useNeuroneStore((s) => s.coherencePhase);
  const coherenceDetail = useNeuroneStore((s) => s.coherenceDetail);
  const setCoherenceReport = useNeuroneStore((s) => s.setCoherenceReport);
  const setCoherenceLoading = useNeuroneStore((s) => s.setCoherenceLoading);
  const setCoherencePhase = useNeuroneStore((s) => s.setCoherencePhase);
  const setCoherenceDetail = useNeuroneStore((s) => s.setCoherenceDetail);
  const dismissCoherenceAnomaly = useNeuroneStore((s) => s.dismissCoherenceAnomaly);
  const clearCoherence = useNeuroneStore((s) => s.clearCoherence);

  const [showDismissed, setShowDismissed] = useState(false);
  const [showContextPreview, setShowContextPreview] = useState(false);
  /** What the advanced analysis would send, per step (privacy preview) */
  const [previewSignals, setPreviewSignals] = useState<string | null>(null);
  const [previewTokens, setPreviewTokens] = useState<number | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  const [coherenceOpen, setCoherenceOpen] = useState(true);
  const [highOpen, setHighOpen] = useState(true);
  const [mediumOpen, setMediumOpen] = useState(true);
  const [lowOpen, setLowOpen] = useState(true);
  const [impulsesOpen, setImpulsesOpen] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  // Analyses cover the open tab, the filters and the query (null: whole dossier)
  const queryScope = useQueryScope(dossierId);
  const analysisTrim = useNeuroneStore((s) => s.contextTrims.analysis);
  // Errors of the last run: LLM impulses that could not be generated,
  // or an analysis that stopped on an unexpected error
  const [impulsesFailure, setImpulsesFailure] = useState<LLMStepFailure | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Advanced analysis: steps and types chosen before it runs
  const [showOptions, setShowOptions] = useState(false);
  const optionsRef = useRef<AdvancedAnalysisOptions | null>(null);

  const activeCount = impulses.filter((i) => !i.dismissed).length;
  const lakeEmpty = !!lakeScope && lakeScope.ids.length === 0;

  /** The impulses of the graph or of the DataLake shown replaced, the others kept */
  const replaceImpulses = useCallback((next: Impulse[]) => {
    setImpulses([...useNeuroneStore.getState().impulses.filter((i) => (i.lake ?? null) !== lakeId), ...next]);
  }, [lakeId]);

  // ─── DataLake: signals on the rows of the scope ────────────

  const [lakePending, setLakePending] = useState<LakeAnalysis | null>(null);

  const readLake = useCallback(async () => {
    if (!lakeScope || lakeScope.ids.length === 0) return null;
    return analyzeLake(await readLakeGraph(dossierId, lakeScope, true));
  }, [lakeScope, dossierId]);

  const startLakeQuick = useCallback(async () => {
    setImpulsesFailure(null);
    setAnalysisError(null);
    setImpulseLoading(true);
    try {
      const a = await readLake();
      if (!a) return;
      const found = lakeAlgorithmicImpulses(dossierId, a);
      replaceImpulses(found);
      void saveImpulses(found);
    } catch (err) {
      console.error('[ImpulseList] DataLake analysis failed:', err);
      setAnalysisError(errorMessage(err));
    } finally {
      setImpulseLoading(false);
    }
  }, [readLake, dossierId, replaceImpulses]);

  const runLakeFull = useCallback(async (a: LakeAnalysis) => {
    if (!synapseConfig) return;
    setShowContextPreview(false);
    setLakePending(null);
    setImpulsesFailure(null);
    setAnalysisError(null);
    setImpulseLoading(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const algo = lakeAlgorithmicImpulses(dossierId, a);
      replaceImpulses(algo);
      let llm: Impulse[] = [];
      try {
        llm = await generateLakeLLMImpulses(synapseConfig, dossierId, a, controller.signal);
      } catch (err) {
        if (isAbortError(err)) throw err;
        console.error('[ImpulseList] DataLake LLM impulses failed:', err);
        setImpulsesFailure({ step: 'impulses', failed: 1, total: 1, message: errorMessage(err) });
      }
      replaceImpulses([...algo, ...llm]);
      void saveImpulses([...algo, ...llm]);
    } catch (err) {
      if (!isAbortError(err)) {
        console.error('[ImpulseList] DataLake analysis failed:', err);
        setAnalysisError(errorMessage(err));
      }
    } finally {
      setImpulseLoading(false);
      abortRef.current = null;
    }
  }, [synapseConfig, dossierId, replaceImpulses]);

  const startLakeFull = useCallback(async () => {
    if (!synapseConfig) return;
    setAnalysisError(null);
    let a: LakeAnalysis | null;
    try {
      a = await readLake();
    } catch (err) {
      setAnalysisError(errorMessage(err));
      return;
    }
    if (!a) return;
    if (isRemoteEndpoint(synapseConfig) && cloudPreviewEnabled && a.signals.length > 0) {
      // What the model gets: the signals, short ids and figures only
      const { material } = lakeSignalsMaterial(a);
      setLakePending(a);
      setPreviewSignals(material);
      setPreviewTokens(Math.round(material.length / CHARS_PER_TOKEN));
      setShowContextPreview(true);
      return;
    }
    await runLakeFull(a);
  }, [synapseConfig, cloudPreviewEnabled, readLake, runLakeFull]);
  const anyLoading = impulseLoading || coherenceLoading;

  // Build label map for AnomalyCard element ID → label resolution
  const labelMap = useMemo(() => {
    const map = new Map<string, string>();
    try {
      const elements = getHostAPI().stores.useDossierStore.getState().elements
        .filter((e: any) => e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId);
      for (const el of elements) {
        map.set(el.id, el.label);
      }
    } catch { /* ignore */ }
    return map;
  }, [dossierId, coherenceReport]);

  // Coherence anomalies grouped by severity
  const coherenceAnomalies = useMemo(() => {
    if (!coherenceReport) return { high: [], medium: [], low: [] };
    const active = showDismissed
      ? coherenceReport.anomalies
      : coherenceReport.anomalies.filter((a) => !a.dismissedAt);
    return {
      high: active.filter((a) => a.severity === 'high'),
      medium: active.filter((a) => a.severity === 'medium'),
      low: active.filter((a) => a.severity === 'low'),
    };
  }, [coherenceReport, showDismissed]);

  const coherenceActiveCount = coherenceReport
    ? coherenceReport.anomalies.filter((a) => !a.dismissedAt).length
    : 0;

  // ─── Quick analysis (algorithmic only, no LLM) ─────────────

  const startQuickAnalysis = useCallback(async () => {
    if (lakeId) return startLakeQuick();
    setImpulsesFailure(null);
    setAnalysisError(null);
    useNeuroneStore.getState().setContextTrim('analysis', null);
    setImpulseLoading(true);
    setCoherenceLoading(true);
    setCoherencePhase('temporal' as CoherencePhase);
    try {
      const algoImpulses = generateAlgorithmicImpulses(dossierId);
      replaceImpulses(algoImpulses);
      if (algoImpulses.length > 0) void saveImpulses(algoImpulses);

      const report = await runQuickCoherence(dossierId);
      setCoherenceReport(report);
      setCoherencePhase('complete' as CoherencePhase);
    } catch (err) {
      console.error('[ImpulseList] Quick analysis failed:', err);
      setAnalysisError(errorMessage(err));
    } finally {
      setImpulseLoading(false);
      setCoherenceLoading(false);
    }
  }, [dossierId, lakeId, startLakeQuick, replaceImpulses]);

  // ─── Full analysis (algorithmic + LLM) ─────────────────────

  const startFullAnalysis = useCallback(() => {
    if (!synapseConfig) return;
    if (lakeId) {
      void startLakeFull();
      return;
    }
    setShowOptions(true);
  }, [synapseConfig, lakeId, startLakeFull]);

  const handleOptionsConfirm = useCallback(async (options: AdvancedAnalysisOptions) => {
    setShowOptions(false);
    optionsRef.current = options;
    if (synapseConfig && isRemoteEndpoint(synapseConfig) && cloudPreviewEnabled) {
      // What each step would send: requests, volume, and its first batch as
      // it goes out (data only). Not the whole graph context, which the
      // steps never send in one piece.
      const [coherence, impulseEst] = await Promise.all([
        estimateCoherenceSteps(synapseConfig, dossierId, options, true),
        options.steps.impulses ? estimateLLMImpulses(synapseConfig, dossierId, options.excludedTypes) : null,
      ]);
      const parts: string[] = [];
      let totalChars = 0;
      const add = (key: string, est: { requests: number; chars: number; sample: string } | undefined | null) => {
        if (!est || est.requests === 0) return;
        totalChars += est.chars;
        const head = `[${t(`coh_step_${key}`)}] ${t('adv_estimate_total', {
          requests: est.requests,
          tokens: Math.round(est.chars / CHARS_PER_TOKEN).toLocaleString(),
        })}`;
        parts.push(est.sample ? `${head}\n\n${est.sample}` : head);
      };
      add('duplicates', coherence.duplicates);
      add('factual', coherence.factual);
      add('synthesis', coherence.synthesis);
      add('impulses', impulseEst);
      setPreviewSignals(parts.join('\n\n────────\n\n'));
      setPreviewTokens(Math.round(totalChars / CHARS_PER_TOKEN));
      setShowContextPreview(true);
      return;
    }
    await runFullAnalysis(options);
  }, [synapseConfig, cloudPreviewEnabled, dossierId]);

  const runFullAnalysis = useCallback(async (options: AdvancedAnalysisOptions) => {
    if (!synapseConfig) return;
    setShowContextPreview(false);
    setImpulsesFailure(null);
    setAnalysisError(null);
    useNeuroneStore.getState().setContextTrim('analysis', null);
    setImpulseLoading(true);
    setCoherenceLoading(true);
    setCoherencePhase('temporal' as CoherencePhase);
    setCoherenceDetail('');

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      // Algorithmic impulses (sync, immediate)
      const algoImpulses = generateAlgorithmicImpulses(dossierId, options.excludedTypes);
      replaceImpulses(algoImpulses);

      // LLM impulses don't depend on the coherence report — start the request now
      // instead of waiting out the whole coherence pass first.
      const llmImpulsesPromise: Promise<Impulse[]> = options.steps.impulses
        ? generateLLMImpulses(synapseConfig, dossierId, controller.signal, options.excludedTypes)
        : Promise.resolve([]);
      // Keep an early failure from surfacing as an unhandled rejection while
      // coherence is still running — it's awaited (and reported) below.
      llmImpulsesPromise.catch(() => {});

      // Full coherence (quick + LLM phases)
      const report = await runFullCoherence(
        synapseConfig,
        dossierId,
        controller.signal,
        (phase: CoherencePhase, detail?: string) => {
          setCoherencePhase(phase);
          setCoherenceDetail(detail ?? '');
        },
        options,
      );
      setCoherenceReport(report);
      setCoherenceLoading(false);

      // LLM impulses — a provider error keeps the other results
      if (options.steps.impulses) {
        setCoherencePhase('llm-impulses' as CoherencePhase);
        setCoherenceDetail('');
      }
      let llmImpulses: Impulse[] = [];
      try {
        llmImpulses = await llmImpulsesPromise;
      } catch (err) {
        if (isAbortError(err)) throw err;
        console.error('[ImpulseList] LLM impulses failed:', err);
        setImpulsesFailure({ step: 'impulses', failed: 1, total: 1, message: errorMessage(err) });
      }
      const allImpulses = [...algoImpulses, ...llmImpulses];
      replaceImpulses(allImpulses);
      if (allImpulses.length > 0) void saveImpulses(allImpulses);
    } catch (err) {
      if (!isAbortError(err)) {
        console.error('[ImpulseList] Full analysis failed:', err);
        setAnalysisError(errorMessage(err));
      }
    } finally {
      setImpulseLoading(false);
      setCoherenceLoading(false);
      setCoherenceDetail('');
      abortRef.current = null;
    }
  }, [synapseConfig, dossierId, replaceImpulses]);

  // ─── Callbacks ─────────────────────────────────────────────

  const handleDismiss = useCallback((id: string) => {
    dismissImpulse(id);
  }, []);

  const handleAsk = useCallback((impulse: Impulse) => {
    const labels = impulse.elementLabels?.join(', ') ?? '';
    const context = labels ? `Concernant ${labels} : ` : '';
    setPendingPrompt(`${context}${impulse.message}`);
    setPendingDeductionContext(DEDUCTION_FRAMES[impulse.type]);
    setCortexTab('dialogue');
  }, []);

  const handleDismissAnomaly = useCallback((id: string) => {
    dismissCoherenceAnomaly(id);
  }, []);

  const handleAskAnomaly = useCallback((anomaly: Anomaly) => {
    const labels = anomaly.elementIds
      .map((id) => labelMap.get(id))
      .filter(Boolean)
      .join(', ');
    const context = labels ? `Concernant ${labels} : ` : '';
    setPendingPrompt(`${context}${anomaly.title} — ${anomaly.description}`);
    setPendingDeductionContext(
      'Analyse cette incoherence detectee dans le graphe. Quelles hypotheses peuvent l\'expliquer ? Quelles verifications mener ?',
    );
    setCortexTab('dialogue');
  }, [labelMap]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setImpulseLoading(false);
    setCoherenceLoading(false);
    setCoherencePhase('idle' as CoherencePhase);
    setCoherenceDetail('');
  }, []);

  const handleContextPreviewConfirm = useCallback(() => {
    if (lakePending) void runLakeFull(lakePending);
    else if (optionsRef.current) void runFullAnalysis(optionsRef.current);
  }, [runFullAnalysis, lakePending, runLakeFull]);

  const handleCopyResults = useCallback(() => {
    const parts: string[] = [];

    // Coherence anomalies
    if (coherenceReport) {
      const active = coherenceReport.anomalies.filter((a) => !a.dismissedAt);
      if (active.length > 0) {
        const date = coherenceReport.analyzedAt.toLocaleDateString();
        const { stats } = coherenceReport;
        const SEV: Record<string, string> = { high: 'haute', medium: 'moyenne', low: 'basse' };
        const CAT: Record<string, string> = {
          temporal: 'temporelle', graph: 'graphe', duplicate: 'même entité', factual: 'factuelle', synthesis: 'synthèse',
        };

        parts.push(`## Analyse de cohérence`);
        parts.push(`*${date} — ${active.length} anomalie${active.length > 1 ? 's' : ''} (${stats.elementsAnalyzed} éléments, ${stats.linksAnalyzed} liens)*\n`);

        for (const sev of ['high', 'medium', 'low'] as const) {
          const items = active.filter((a) => a.severity === sev);
          if (items.length === 0) continue;
          parts.push(`### Sévérité ${SEV[sev]}\n`);
          for (const a of items) {
            const labels = a.elementIds.map((id) => labelMap.get(id)).filter(Boolean).join(', ');
            parts.push(`- **${a.title}** (${CAT[a.category] ?? a.category}, confiance ${Math.round(a.confidence * 100)}%)`);
            parts.push(`  ${a.description}`);
            if (labels) parts.push(`  Éléments : ${labels}`);
            parts.push('');
          }
        }
      }
    }

    // Impulses
    const activeImpulses = impulses.filter((i) => !i.dismissed);
    if (activeImpulses.length > 0) {
      const TYPE_LABEL: Record<string, string> = {
        anomaly: 'Anomalie', gap: 'Lacune', pattern: 'Pattern', temporal: 'Temporel', suggestion: 'Suggestion',
      };
      parts.push(`## Observations`);
      parts.push(`*${activeImpulses.length} observation${activeImpulses.length > 1 ? 's' : ''}*\n`);
      for (const imp of sortImpulses(activeImpulses)) {
        const labels = imp.elementLabels?.join(', ') ?? '';
        parts.push(`- **${imp.title}** (${TYPE_LABEL[imp.type] ?? imp.type}, ${imp.source === 'algorithmic' ? 'graphe' : 'IA'})`);
        parts.push(`  ${imp.message}`);
        if (labels) parts.push(`  Éléments : ${labels}`);
        parts.push('');
      }
    }

    if (parts.length === 0) return;

    void navigator.clipboard.writeText(parts.join('\n').trimEnd()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [coherenceReport, labelMap, impulses]);

  const visibleImpulses = showDismissed
    ? impulses
    : impulses.filter((i) => !i.dismissed);
  const sorted = sortImpulses(visibleImpulses);

  const hasAnyDismissed =
    impulses.some((i) => i.dismissed) ||
    (coherenceReport?.anomalies.some((a) => a.dismissedAt) ?? false);

  const llmFailures: LLMStepFailure[] = [
    ...(coherenceReport?.llmFailures ?? []),
    ...(impulsesFailure ? [impulsesFailure] : []),
  ];

  const hasCoherenceResults =
    coherenceAnomalies.high.length > 0 ||
    coherenceAnomalies.medium.length > 0 ||
    coherenceAnomalies.low.length > 0;

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border-default shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            onClick={startQuickAnalysis}
            disabled={anyLoading || lakeEmpty}
            className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium border border-border-default rounded hover:bg-bg-secondary disabled:opacity-50 text-text-primary"
            title={t('coherence_quick_tooltip')}
          >
            <Zap className="w-3.5 h-3.5" />
            {t('coherence_quick')}
          </button>
          {synapseConfig && (
            <button
              onClick={startFullAnalysis}
              disabled={anyLoading || lakeEmpty}
              className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium border border-border-default rounded hover:bg-bg-secondary disabled:opacity-50 text-text-primary"
              title={t('coherence_full_tooltip')}
            >
              {anyLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              {anyLoading ? t('analyzing') : t('coherence_full')}
            </button>
          )}
          {anyLoading && (
            <button
              onClick={handleCancel}
              className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-error border border-error/30 rounded hover:bg-error/5"
              title={t('stop')}
            >
              <Square className="w-3 h-3 fill-current" />
              {t('stop')}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {(activeCount > 0 || coherenceActiveCount > 0) && (
            <span className="text-[10px] text-text-secondary">
              {activeCount > 0 && `${activeCount} obs.`}
              {activeCount > 0 && coherenceActiveCount > 0 && ' · '}
              {coherenceActiveCount > 0 && `${coherenceActiveCount} ${t('coherence_anomalies_short')}`}
            </span>
          )}
          {hasAnyDismissed && (
            <button
              onClick={() => setShowDismissed(!showDismissed)}
              className="flex items-center gap-1 text-[10px] text-text-tertiary hover:text-text-secondary"
            >
              {showDismissed ? (
                <EyeOff className="w-3 h-3" />
              ) : (
                <Eye className="w-3 h-3" />
              )}
              {showDismissed ? t('hide_dismissed') : t('show_dismissed')}
            </button>
          )}
          {(impulses.length > 0 || coherenceReport) && !anyLoading && (
            <button
              onClick={handleCopyResults}
              className="p-1 text-text-tertiary hover:text-text-secondary"
              title={t('copy_coherence_report')}
            >
              {copied
                ? <Check className="w-3 h-3 text-success" />
                : <Clipboard className="w-3 h-3" />}
            </button>
          )}
          {(impulses.length > 0 || coherenceReport) && (
            <button
              onClick={() => { replaceImpulses([]); if (!lakeId) clearCoherence(); setImpulsesFailure(null); setAnalysisError(null); useNeuroneStore.getState().setContextTrim('analysis', null); }}
              className="p-1 text-text-tertiary hover:text-text-secondary"
              title={t('clear_results')}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {lakeScope && (
        <p className="px-3 py-1 text-xs text-text-tertiary border-b border-border-default shrink-0">
          {lakeScope.reason
            ? t(`lake_scope_${lakeScope.reason}`)
            : lakeScope.source === 'none'
            ? t('lake_scope_none', { total: lakeScope.total })
            : t('lake_scope_line', { what: t(`lake_scope_${lakeScope.source}`), count: lakeScope.ids.length, total: lakeScope.total })}
        </p>
      )}

      {!lakeScope && queryScope !== null && (
        <p className="px-3 py-1 text-xs text-text-tertiary border-b border-border-default shrink-0">
          {t('context_limited_query', queryScope)}
        </p>
      )}

      {/* Phase indicator */}
      {anyLoading && coherencePhase !== 'idle' && coherencePhase !== 'complete' && (
        <div className="px-3 py-1.5 border-b border-border-default bg-bg-secondary">
          <div className="flex items-center gap-2 min-w-0">
            <Loader2 className="w-3 h-3 animate-spin text-text-tertiary shrink-0" />
            <span className="text-[10px] text-text-secondary truncate">
              {t(PHASE_LABELS[coherencePhase])}
              {coherenceDetail && (
                <span className="text-text-tertiary ml-1">
                  {coherenceDetail}
                </span>
              )}
            </span>
          </div>
        </div>
      )}

      {/* What the last advanced analysis left out, by choice */}
      {!anyLoading && coherenceReport?.options && (() => {
        const { steps, excludedTypes } = coherenceReport.options;
        const skipped = (Object.keys(steps) as (keyof typeof steps)[])
          .filter((k) => !steps[k])
          .map((k) => t(`coh_step_${k}`));
        const parts: string[] = [];
        if (skipped.length > 0) parts.push(t('adv_skipped_steps', { steps: skipped.join(', ') }));
        if (excludedTypes.length > 0) {
          parts.push(t('adv_excluded_types', {
            types: excludedTypes.map((x) => x || t('adv_no_type')).join(', '),
          }));
        }
        return parts.length > 0 ? (
          <p className="px-3 py-1 text-xs text-text-tertiary border-b border-border-default shrink-0">
            {parts.join(' · ')}
          </p>
        ) : null;
      })()}

      {/* LLM context cut to fit the model window */}
      {!anyLoading && analysisTrim && (
        <div className="flex items-start gap-2 px-3 py-1.5 border-b border-border-default shrink-0">
          <p className="flex-1 text-xs text-warning">
            {t('context_trimmed', { omitted: analysisTrim.omitted, total: analysisTrim.total })}
          </p>
          <button
            onClick={() => useNeuroneStore.getState().setContextTrim('analysis', null)}
            className="text-text-tertiary hover:text-text-primary shrink-0"
            title={t('close')}
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Errors of the last run */}
      {!anyLoading && (analysisError || llmFailures.length > 0) && (
        <div className="px-3 py-2 border-b border-border-default bg-error/5 shrink-0 max-h-40 overflow-y-auto">
          <div className="flex items-center gap-1.5 text-xs font-medium text-error">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            {analysisError ? t('analysis_failed') : t('llm_failures_title')}
          </div>
          {analysisError && (
            <p className="text-xs text-text-secondary mt-1 whitespace-pre-line break-words">{analysisError}</p>
          )}
          {llmFailures.map((f) => (
            <div key={f.step} className="mt-1">
              <p className="text-xs text-text-primary">
                {t('llm_step_failed', { step: t(`coh_step_${f.step}`), failed: f.failed, total: f.total })}
              </p>
              <p className="text-xs text-text-secondary whitespace-pre-line break-words">{f.message}</p>
            </div>
          ))}
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {!hasCoherenceResults && sorted.length === 0 && !anyLoading ? (
          <div className="flex items-center justify-center h-full px-6">
            <p className="text-xs text-text-tertiary text-center">
              {t('impulse_empty')}
            </p>
          </div>
        ) : (
          <div className="p-3 space-y-1">
            {/* Coherence section */}
            {hasCoherenceResults && (
              <div>
                <button
                  onClick={() => setCoherenceOpen(!coherenceOpen)}
                  className="flex items-center justify-between w-full py-1 group"
                >
                  <div className="flex items-center gap-1">
                    {coherenceOpen
                      ? <ChevronDown className="w-3 h-3 text-text-tertiary" />
                      : <ChevronRight className="w-3 h-3 text-text-tertiary" />}
                    <span className="text-[10px] font-semibold uppercase text-text-tertiary tracking-wider">
                      {t('coherence_section_title')}
                    </span>
                    <span className="text-[10px] text-text-tertiary">
                      ({coherenceActiveCount})
                    </span>
                  </div>
                  {coherenceReport && (
                    <span className="text-[10px] text-text-tertiary">
                      {formatTimeAgo(coherenceReport.analyzedAt, t)}
                      {coherenceReport.llmUsed && ' · LLM'}
                    </span>
                  )}
                </button>

                {coherenceOpen && (
                  <div className="space-y-1 mt-1">
                    {/* High severity */}
                    {coherenceAnomalies.high.length > 0 && (
                      <div>
                        <button
                          onClick={() => setHighOpen(!highOpen)}
                          className="flex items-center gap-1 py-0.5 pl-3"
                        >
                          {highOpen
                            ? <ChevronDown className="w-2.5 h-2.5 text-error" />
                            : <ChevronRight className="w-2.5 h-2.5 text-error" />}
                          <span className="text-[10px] font-medium text-error">
                            {t('severity_error')} ({coherenceAnomalies.high.length})
                          </span>
                        </button>
                        {highOpen && (
                          <div className="space-y-1.5 mt-1">
                            {coherenceAnomalies.high.map((a) => (
                              <AnomalyCard
                                key={a.id}
                                anomaly={a}
                                labelMap={labelMap}
                                onDismiss={handleDismissAnomaly}
                                onAsk={handleAskAnomaly}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Medium severity */}
                    {coherenceAnomalies.medium.length > 0 && (
                      <div>
                        <button
                          onClick={() => setMediumOpen(!mediumOpen)}
                          className="flex items-center gap-1 py-0.5 pl-3"
                        >
                          {mediumOpen
                            ? <ChevronDown className="w-2.5 h-2.5 text-warning" />
                            : <ChevronRight className="w-2.5 h-2.5 text-warning" />}
                          <span className="text-[10px] font-medium text-warning">
                            {t('severity_warning')} ({coherenceAnomalies.medium.length})
                          </span>
                        </button>
                        {mediumOpen && (
                          <div className="space-y-1.5 mt-1">
                            {coherenceAnomalies.medium.map((a) => (
                              <AnomalyCard
                                key={a.id}
                                anomaly={a}
                                labelMap={labelMap}
                                onDismiss={handleDismissAnomaly}
                                onAsk={handleAskAnomaly}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Low severity */}
                    {coherenceAnomalies.low.length > 0 && (
                      <div>
                        <button
                          onClick={() => setLowOpen(!lowOpen)}
                          className="flex items-center gap-1 py-0.5 pl-3"
                        >
                          {lowOpen
                            ? <ChevronDown className="w-2.5 h-2.5 text-text-secondary" />
                            : <ChevronRight className="w-2.5 h-2.5 text-text-secondary" />}
                          <span className="text-[10px] font-medium text-text-secondary">
                            {t('severity_info')} ({coherenceAnomalies.low.length})
                          </span>
                        </button>
                        {lowOpen && (
                          <div className="space-y-1.5 mt-1">
                            {coherenceAnomalies.low.map((a) => (
                              <AnomalyCard
                                key={a.id}
                                anomaly={a}
                                labelMap={labelMap}
                                onDismiss={handleDismissAnomaly}
                                onAsk={handleAskAnomaly}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {sorted.length > 0 && (
                  <div className="border-t border-border-default my-2" />
                )}
              </div>
            )}

            {/* Impulses section */}
            {sorted.length > 0 && (
              <div>
                {hasCoherenceResults && (
                  <button
                    onClick={() => setImpulsesOpen(!impulsesOpen)}
                    className="flex items-center gap-1 py-1"
                  >
                    {impulsesOpen
                      ? <ChevronDown className="w-3 h-3 text-text-tertiary" />
                      : <ChevronRight className="w-3 h-3 text-text-tertiary" />}
                    <span className="text-[10px] font-semibold uppercase text-text-tertiary tracking-wider">
                      {t('impulses')}
                    </span>
                    <span className="text-[10px] text-text-tertiary">
                      ({activeCount})
                    </span>
                  </button>
                )}
                {(impulsesOpen || !hasCoherenceResults) && (
                  <div className="space-y-1.5 mt-1">
                    {sorted.map((impulse) => (
                      <ImpulseCard
                        key={impulse.id}
                        impulse={impulse}
                        onDismiss={handleDismiss}
                        onAsk={handleAsk}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Advanced analysis: steps and types */}
      {showOptions && (
        <AdvancedAnalysisDialog
          dossierId={dossierId}
          onConfirm={(options) => void handleOptionsConfirm(options)}
          onCancel={() => setShowOptions(false)}
        />
      )}

      {/* Context preview modal */}
      {showContextPreview && previewSignals !== null && (
        <ContextPreview
          rawData={previewSignals}
          tokenTotal={previewTokens}
          onConfirm={handleContextPreviewConfirm}
          onCancel={() => { setShowContextPreview(false); setLakePending(null); }}
        />
      )}

    </div>
  );
}
