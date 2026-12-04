// ─── Cross-Analysis Modal ───────────────────────────────────
//
// Main modal for cross-investigation analysis.
// States: selection → loading → results.
// Accessed from home page via CrossAnalysisButton.

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { X, Loader2, GitCompareArrows, Trash2, ChevronRight, AlertCircle, Search } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { CrossAnalysisResults } from './CrossAnalysisResults.tsx';
import { ContextPreview } from './ContextPreview.tsx';
import { runCrossAnalysis, crossAnalysisPreview, forgetCrossPreview, type CrossAnalysisPhase } from '../services/crossAnalysisService.ts';
import { isRemoteEndpoint } from '../services/endpointLocality.ts';
import {
  saveCrossAnalysis,
  listCrossAnalyses,
  deleteCrossAnalysis,
} from '../db/neuroneDb.ts';
import { getHostAPI } from '../hostAPI.ts';
import type { CrossAnalysisResult, CrossEntityMatch, CrossPattern } from '../types/neurone.ts';

// ─── Types ──────────────────────────────────────────────────

interface DossierItem {
  id: string;
  name: string;
  elementCount: number;
  linkCount: number;
}

type ModalState = 'selection' | 'loading' | 'results';

// ─── Component ──────────────────────────────────────────────

export function CrossAnalysisModal() {
  const open = useNeuroneStore((s) => s.crossAnalysisOpen);
  const setCrossAnalysisOpen = useNeuroneStore((s) => s.setCrossAnalysisOpen);
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const cloudPreviewEnabled = useNeuroneStore((s) => s.cloudPreviewEnabled);
  const { t } = useTranslation('neurone');

  const [state, setState] = useState<ModalState>('selection');
  const [dossiers, setDossiers] = useState<DossierItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loadingPhase, setLoadingPhase] = useState<CrossAnalysisPhase>('loading');
  const [result, setResult] = useState<CrossAnalysisResult | null>(null);
  const [history, setHistory] = useState<CrossAnalysisResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [showContextPreview, setShowContextPreview] = useState(false);
  /** Data the analysis would send, as it would go out (privacy preview) */
  const [previewData, setPreviewData] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Load dossiers and history on open
  useEffect(() => {
    if (!open) return;
    setState('selection');
    setSelected(new Set());
    setResult(null);
    setError(null);

    void loadData();
  }, [open]);

  const loadData = async () => {
    const { dossierRepository } = getHostAPI().repositories;
    const [allInvs, allHistory] = await Promise.all([
      dossierRepository.getAll(),
      listCrossAnalyses(),
    ]);

    const items: DossierItem[] = [];
    for (const inv of allInvs) {
      const stats = await (dossierRepository as any).getStats(inv.id);
      items.push({
        id: inv.id,
        name: inv.name,
        elementCount: stats.elementCount,
        linkCount: stats.linkCount,
      });
    }

    setDossiers(items);
    setHistory(allHistory);
  };

  const toggleSelection = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const startAnalysis = useCallback(async () => {
    if (selected.size < 2) return;

    // Cloud preview gate
    if (
      synapseConfig &&
      isRemoteEndpoint(synapseConfig) &&
      cloudPreviewEnabled
    ) {
      // The preview shows the data as it will go out
      // (a few seconds on large dossiers: the loading view meanwhile)
      setPreviewData(null);
      setError(null);
      setLoadingPhase('loading');
      setState('loading');
      try {
        setPreviewData(await crossAnalysisPreview(synapseConfig, Array.from(selected)));
        setShowContextPreview(true);
      } catch (err) {
        console.error('[CrossAnalysis] Preview failed:', err);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setState('selection');
      }
      return;
    }

    await executeAnalysis();
  }, [selected, synapseConfig, cloudPreviewEnabled]);

  const executeAnalysis = useCallback(async () => {
    setShowContextPreview(false);
    setState('loading');
    setError(null);

    const controller = new AbortController();
    abortRef.current = controller;

    const ids = Array.from(selected);

    try {
      const analysisResult = await runCrossAnalysis(
        synapseConfig,
        ids,
        controller.signal,
        (phase) => setLoadingPhase(phase),
      );

      setResult(analysisResult);
      setState('results');

      // Persist
      void saveCrossAnalysis(analysisResult);
      void listCrossAnalyses().then(setHistory);
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setState('selection');
        return;
      }
      setError((err as Error).message);
      setState('selection');
    } finally {
      abortRef.current = null;
    }
  }, [selected, synapseConfig]);

  const handleDismissMatch = useCallback((id: string) => {
    setResult((prev) => {
      if (!prev) return prev;
      const updated: CrossAnalysisResult = {
        ...prev,
        entityMatches: prev.entityMatches.map((m: CrossEntityMatch) =>
          m.id === id ? { ...m, dismissed: true } : m,
        ),
      };
      void saveCrossAnalysis(updated);
      return updated;
    });
  }, []);

  const handleDismissPattern = useCallback((id: string) => {
    setResult((prev) => {
      if (!prev) return prev;
      const updated: CrossAnalysisResult = {
        ...prev,
        patterns: prev.patterns.map((p: CrossPattern) =>
          p.id === id ? { ...p, dismissed: true } : p,
        ),
      };
      void saveCrossAnalysis(updated);
      return updated;
    });
  }, []);

  const handleDeleteHistory = useCallback(async (id: string) => {
    await deleteCrossAnalysis(id);
    setHistory((prev) => prev.filter((h) => h.id !== id));
  }, []);

  const handleViewHistory = useCallback((item: CrossAnalysisResult) => {
    setResult(item);
    setState('results');
  }, []);

  const handleClose = () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    setCrossAnalysisOpen(false);
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-4xl max-h-[80vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default shrink-0">
          <div className="flex items-center gap-2">
            <GitCompareArrows className="w-4 h-4 text-text-secondary" />
            <h2 className="text-sm font-semibold text-text-primary">
              {t('cross_analysis_title')}
            </h2>
          </div>
          <button
            onClick={handleClose}
            className="p-1 text-text-tertiary hover:text-text-primary"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex flex-col min-h-0">
          {state === 'selection' && (
            <SelectionView
              dossiers={dossiers}
              selected={selected}
              onToggle={toggleSelection}
              onAnalyze={startAnalysis}
              history={history}
              onViewHistory={handleViewHistory}
              onDeleteHistory={handleDeleteHistory}
              error={error}
            />
          )}

          {state === 'loading' && (
            <div className="flex-1 flex flex-col items-center justify-center gap-6 py-12">
              {/* Phase stepper */}
              <div className="flex items-center">
                {([
                  { key: 'loading' as const, label: t('phase_data') },
                  { key: 'algorithmic' as const, label: t('phase_algorithmic') },
                  ...(synapseConfig ? [{ key: 'llm' as const, label: t('phase_ai') }] : []),
                ] as { key: CrossAnalysisPhase; label: string }[]).map((step, i) => {
                  const order: CrossAnalysisPhase[] = ['loading', 'algorithmic', 'llm', 'complete'];
                  const ci = order.indexOf(loadingPhase);
                  const si = order.indexOf(step.key);
                  const done = si < ci;
                  const active = step.key === loadingPhase;
                  return (
                    <div key={step.key} className="flex items-center">
                      {i > 0 && (
                        <div className={`w-8 h-px mx-2 ${done ? 'bg-accent' : 'bg-border-default'}`} />
                      )}
                      <div className="flex flex-col items-center gap-1">
                        <div className={`w-2 h-2 rounded-full ${
                          done ? 'bg-accent' : active ? 'bg-accent animate-pulse' : 'bg-border-default'
                        }`} />
                        <span className={`text-[10px] ${
                          done || active ? 'text-text-secondary' : 'text-text-tertiary'
                        }`}>
                          {step.label}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
              <Loader2 className="w-5 h-5 animate-spin text-text-tertiary" />
              <button
                onClick={() => abortRef.current?.abort()}
                className="text-xs text-text-tertiary hover:text-text-primary"
              >
                {t('cancel')}
              </button>
            </div>
          )}

          {state === 'results' && result && (
            <div className="flex-1 flex flex-col min-h-0">
              {/* Result header */}
              <div className="flex items-center justify-between px-4 py-2 border-b border-border-default shrink-0">
                <div className="flex items-center gap-2 text-xs text-text-secondary">
                  <span>{(result.dossierNames ?? []).join(' + ')}</span>
                  {result.error && (
                    <span className="flex items-center gap-1 text-warning">
                      <AlertCircle className="w-3 h-3" />
                      {result.error}
                    </span>
                  )}
                </div>
                <button
                  onClick={() => {
                    setState('selection');
                    setResult(null);
                  }}
                  className="text-xs text-text-tertiary hover:text-text-secondary"
                >
                  {t('cross_new_analysis')}
                </button>
              </div>

              <CrossAnalysisResults
                entityMatches={result.entityMatches}
                patterns={result.patterns}
                onDismissMatch={handleDismissMatch}
                onDismissPattern={handleDismissPattern}
                discardedPatterns={result.discardedPatterns}
              />
            </div>
          )}
        </div>
      </div>

      {/* Context preview (cloud providers) */}
      {showContextPreview && previewData !== null && (
        <ContextPreview
          rawData={previewData}
          onConfirm={() => void executeAnalysis()}
          onCancel={() => { forgetCrossPreview(); setShowContextPreview(false); }}
        />
      )}
    </div>
  );
}

// ─── Selection View ─────────────────────────────────────────

function SelectionView({
  dossiers,
  selected,
  onToggle,
  onAnalyze,
  history,
  onViewHistory,
  onDeleteHistory,
  error,
}: {
  dossiers: DossierItem[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onAnalyze: () => void;
  history: CrossAnalysisResult[];
  onViewHistory: (item: CrossAnalysisResult) => void;
  onDeleteHistory: (id: string) => void;
  error: string | null;
}) {
  const { t } = useTranslation('neurone');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    if (!search.trim()) return dossiers;
    const q = search.toLowerCase();
    return dossiers.filter((d) => d.name.toLowerCase().includes(q));
  }, [dossiers, search]);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Search + scrollable dossier list */}
      <div className="flex-1 flex flex-col min-h-0 p-4 pb-0">
        <p className="text-xs text-text-secondary mb-2 shrink-0">
          {t('cross_select_dossiers')}
        </p>

        {error && (
          <div className="flex items-center gap-2 px-3 py-2 mb-2 text-xs text-error bg-error/10 border border-error/20 rounded shrink-0">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            {error}
          </div>
        )}

        {/* Search */}
        <div className="relative mb-2 shrink-0">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('search_dossiers')}
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-bg-secondary border border-border-default rounded text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
          />
        </div>

        {/* Dossier list (scrollable) */}
        <div className="flex-1 overflow-y-auto space-y-1 min-h-0">
          {filtered.map((inv) => (
            <label
              key={inv.id}
              className={`flex items-center gap-3 px-3 py-2 rounded cursor-pointer hover:bg-bg-secondary ${
                selected.has(inv.id) ? 'bg-bg-tertiary' : ''
              }`}
            >
              <input
                type="checkbox"
                checked={selected.has(inv.id)}
                onChange={() => onToggle(inv.id)}
                className="shrink-0"
              />
              <div className="flex-1 min-w-0">
                <span className="text-sm text-text-primary truncate block">
                  {inv.name}
                </span>
                <span className="text-[10px] text-text-tertiary">
                  {inv.elementCount} {t('elements').toLowerCase()}, {inv.linkCount} {t('links').toLowerCase()}
                </span>
              </div>
            </label>
          ))}

          {filtered.length === 0 && dossiers.length > 0 && (
            <p className="text-xs text-text-tertiary text-center py-4">
              {t('no_results')}
            </p>
          )}

          {dossiers.length === 0 && (
            <p className="text-xs text-text-tertiary text-center py-4">
              {t('no_dossiers')}
            </p>
          )}
        </div>
      </div>

      {/* Sticky bottom: analyze button + history */}
      <div className="shrink-0 border-t border-border-default">
        <div className="px-4 py-3">
          <button
            onClick={onAnalyze}
            disabled={selected.size < 2}
            className="w-full flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50 disabled:cursor-default"
          >
            <GitCompareArrows className="w-4 h-4" />
            {t('cross_analyze')} ({selected.size})
          </button>
        </div>

        {/* History */}
        {history.length > 0 && (
          <div className="border-t border-border-default px-4 py-3 max-h-40 overflow-y-auto">
            <h3 className="text-xs font-semibold text-text-secondary mb-2">
              {t('cross_history')}
            </h3>
            <div className="space-y-1">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center gap-2 px-3 py-2 rounded hover:bg-bg-secondary group"
                >
                  <button
                    onClick={() => onViewHistory(item)}
                    className="flex-1 text-left min-w-0"
                  >
                    <span className="text-xs text-text-primary truncate block">
                      {(item.dossierNames ?? []).join(' + ')}
                    </span>
                    <span className="text-[10px] text-text-tertiary">
                      {item.entityMatches.length} {t('correspondences')}, {item.patterns.length} {t('cross_patterns').toLowerCase()}
                      {' · '}
                      {item.createdAt instanceof Date
                        ? item.createdAt.toLocaleDateString()
                        : new Date(item.createdAt).toLocaleDateString()
                    }
                    </span>
                  </button>
                  <ChevronRight className="w-3 h-3 text-text-tertiary shrink-0" />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void onDeleteHistory(item.id);
                    }}
                    className="shrink-0 p-1 text-text-tertiary hover:text-error opacity-0 group-hover:opacity-100"
                    title={t('delete')}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
