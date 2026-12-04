// ─── Advanced Analysis Dialog ───────────────────────────────
//
// Chosen before an advanced analysis runs: which LLM steps, which element
// types. Fewer steps or types = fewer tokens; types that are duplicates by
// nature (numbered documents…) can be left out.

import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { getHostAPI } from '../hostAPI.ts';
import { getScopedElementIds } from '../services/contextBuilderService.ts';
import type { AdvancedAnalysisOptions } from '../types/neurone.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { estimateCoherenceSteps } from '../services/coherenceService.ts';
import { estimateLLMImpulses } from '../services/analysisService.ts';
import { CHARS_PER_TOKEN } from '../services/synapseService.ts';

type StepKey = keyof AdvancedAnalysisOptions['steps'];
const STEP_KEYS: StepKey[] = ['duplicates', 'factual', 'synthesis', 'impulses'];

const STORAGE_PREFIX = 'oneneurone:advancedAnalysis:';

/** Last choices for this dossier, or everything. */
export function loadAdvancedOptions(dossierId: string): AdvancedAnalysisOptions {
  const all: AdvancedAnalysisOptions = {
    steps: { duplicates: true, factual: true, synthesis: true, impulses: true },
    excludedTypes: [],
  };
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + dossierId);
    if (!raw) return all;
    const saved = JSON.parse(raw) as Partial<AdvancedAnalysisOptions>;
    return {
      steps: { ...all.steps, ...(saved.steps ?? {}) },
      excludedTypes: Array.isArray(saved.excludedTypes)
        ? saved.excludedTypes.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch {
    return all;
  }
}

function saveAdvancedOptions(dossierId: string, options: AdvancedAnalysisOptions): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + dossierId, JSON.stringify(options));
  } catch { /* storage unavailable: choices are not remembered */ }
}

interface AdvancedAnalysisDialogProps {
  dossierId: string;
  onConfirm: (options: AdvancedAnalysisOptions) => void;
  onCancel: () => void;
}

export function AdvancedAnalysisDialog({ dossierId, onConfirm, onCancel }: AdvancedAnalysisDialogProps) {
  const { t } = useTranslation('neurone');
  const [options, setOptions] = useState(() => loadAdvancedOptions(dossierId));

  // Types of the elements in scope (open tab, filters, query), with their count
  const types = useMemo(() => {
    const scope = getScopedElementIds(dossierId);
    const counts = new Map<string, number>();
    for (const e of getHostAPI().stores.useDossierStore.getState().elements) {
      if (!(e.dossierId === dossierId || e.dossierId === '' || e.investigationId === dossierId)) continue;
      if (e.isGroup || e.isAnnotation || (scope && !scope.has(e.id))) continue;
      const type = e.tags?.[0] ?? '';
      counts.set(type, (counts.get(type) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [dossierId]);

  // Requests and volume each step would send, recomputed as the choices change
  const synapseConfig = useNeuroneStore((st) => st.synapseConfig);
  const [estimate, setEstimate] = useState<Partial<Record<StepKey, { requests: number; chars: number }>> | null>(null);
  useEffect(() => {
    if (!synapseConfig) return;
    let cancelled = false;
    setEstimate(null);
    const timer = setTimeout(async () => {
      try {
        const [coherence, impulses] = await Promise.all([
          estimateCoherenceSteps(synapseConfig, dossierId, options),
          options.steps.impulses ? estimateLLMImpulses(synapseConfig, dossierId, options.excludedTypes) : null,
        ]);
        if (!cancelled) setEstimate({ ...coherence, ...(impulses && { impulses }) });
      } catch {
        if (!cancelled) setEstimate({});
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [synapseConfig, dossierId, options]);
  const totals = estimate
    ? STEP_KEYS.reduce((acc, k) => (options.steps[k] && estimate[k]
      ? { requests: acc.requests + estimate[k]!.requests, chars: acc.chars + estimate[k]!.chars }
      : acc), { requests: 0, chars: 0 })
    : null;

  const excluded = new Set(options.excludedTypes);
  const analyzedCount = types.reduce((n, [type, count]) => (excluded.has(type) ? n : n + count), 0);
  const anyStep = STEP_KEYS.some((k) => options.steps[k]);

  const toggleStep = (key: StepKey) =>
    setOptions((o) => ({ ...o, steps: { ...o.steps, [key]: !o.steps[key] } }));

  const toggleType = (type: string) =>
    setOptions((o) => ({
      ...o,
      excludedTypes: o.excludedTypes.includes(type)
        ? o.excludedTypes.filter((x) => x !== type)
        : [...o.excludedTypes, type],
    }));

  const setAllTypes = (on: boolean) =>
    setOptions((o) => ({ ...o, excludedTypes: on ? [] : types.map(([type]) => type) }));

  const handleConfirm = () => {
    // Types no longer in the dossier are not kept
    const present = new Set(types.map(([type]) => type));
    const clean = { ...options, excludedTypes: options.excludedTypes.filter((x) => present.has(x)) };
    saveAdvancedOptions(dossierId, clean);
    onConfirm(clean);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div
        className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-md flex flex-col"
        style={{ maxHeight: '80vh' }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <h2 className="text-sm font-semibold text-text-primary">{t('adv_title')}</h2>
          <button onClick={onCancel} className="text-text-tertiary hover:text-text-primary" title={t('close')}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4 min-h-0">
          {/* LLM steps */}
          <div>
            <p className="text-xs text-text-secondary font-medium uppercase tracking-wider">{t('adv_steps')}</p>
            <div className="mt-2 space-y-1.5">
              {STEP_KEYS.map((key) => (
                <label key={key} className="flex items-center gap-2 text-sm text-text-primary cursor-pointer">
                  <input type="checkbox" checked={options.steps[key]} onChange={() => toggleStep(key)} />
                  <span className="flex-1">{t(`coh_step_${key}`)}</span>
                  {options.steps[key] && estimate?.[key] && (
                    <span className="text-xs text-text-tertiary">{t('adv_requests', { count: estimate[key]!.requests })}</span>
                  )}
                </label>
              ))}
            </div>
            <p className="text-xs text-text-tertiary mt-1.5">{t('adv_steps_hint')}</p>
          </div>

          {/* Element types */}
          <div>
            <div className="flex items-center justify-between">
              <p className="text-xs text-text-secondary font-medium uppercase tracking-wider">{t('adv_types')}</p>
              <div className="flex gap-2 text-xs">
                <button onClick={() => setAllTypes(true)} className="text-text-tertiary hover:text-text-primary">
                  {t('adv_all')}
                </button>
                <button onClick={() => setAllTypes(false)} className="text-text-tertiary hover:text-text-primary">
                  {t('adv_none')}
                </button>
              </div>
            </div>
            <div className="mt-2 space-y-1.5">
              {types.map(([type, count]) => (
                <label key={type} className="flex items-center gap-2 text-sm text-text-primary cursor-pointer">
                  <input type="checkbox" checked={!excluded.has(type)} onChange={() => toggleType(type)} />
                  <span className="flex-1 truncate">{type || t('adv_no_type')}</span>
                  <span className="text-xs text-text-tertiary">{count}</span>
                </label>
              ))}
            </div>
            <p className="text-xs text-text-tertiary mt-1.5">{t('adv_types_hint')}</p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-border-default bg-bg-secondary">
          <span className="text-xs text-text-secondary">
            {t('adv_elements_count', { count: analyzedCount })}
            <br />
            <span className="text-text-tertiary">
              {totals
                ? t('adv_estimate_total', {
                  requests: totals.requests,
                  tokens: Math.round(totals.chars / CHARS_PER_TOKEN).toLocaleString(),
                })
                : t('adv_estimating')}
            </span>
          </span>
          <div className="flex gap-2">
            <button
              onClick={onCancel}
              className="border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary px-3 py-1.5 text-sm font-medium rounded"
            >
              {t('cancel')}
            </button>
            <button
              onClick={handleConfirm}
              disabled={!anyStep || analyzedCount === 0}
              className="bg-accent text-white hover:bg-accent-hover px-3 py-1.5 text-sm font-medium rounded disabled:opacity-50"
            >
              {t('adv_run')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
