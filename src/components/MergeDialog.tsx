import { useState, useMemo } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { X, Search, ArrowRight, Check } from 'lucide-react';
import { getHostAPI } from '../hostAPI.ts';
import { resolveTypeTag } from '../utils/tagResolver.ts';
import type { ExtractedEntity } from '../types/neurone.ts';
import type { MergeSelection } from '../services/extractionService.ts';
import { formatLocalDate, formatPropertyValue } from '../utils/dateFormat.ts';

// ─── Types ──────────────────────────────────────────────────

interface MatchCandidate {
  id: string;
  label: string;
  tags: string[];
  similarity: number;
  source: 'llm' | 'algo' | 'exact' | 'search';
  properties: { key: string; value: string }[];
  notes: string;
  date: string | null;
}

interface MergeDialogProps {
  entity: ExtractedEntity;
  /** Pre-matched candidates (sorted by similarity desc) */
  candidates: MatchCandidate[];
  onMerge: (targetId: string, selection: MergeSelection) => void;
  onCreateNew: () => void;
  onCancel: () => void;
}

// ─── Step 1: Choose destination ─────────────────────────────

function StepChoose({
  entity,
  candidates,
  onSelect,
  onCreateNew,
  onCancel,
}: {
  entity: ExtractedEntity;
  candidates: MatchCandidate[];
  onSelect: (candidate: MatchCandidate) => void;
  onCreateNew: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('neurone');
  const [search, setSearch] = useState('');

  // Search existing elements beyond auto-detected candidates
  const searchResults = useMemo(() => {
    if (search.length < 2) return [];
    const needle = search.toLowerCase();
    const candidateIds = new Set(candidates.map((c) => c.id));
    const elements: any[] = getHostAPI().stores.useDossierStore.getState().elements
      .filter((e: any) => !e.isGroup && !e.isAnnotation && !candidateIds.has(e.id));
    return elements
      .filter((e: any) => e.label.toLowerCase().includes(needle))
      .slice(0, 10)
      .map((e: any): MatchCandidate => ({
        id: e.id,
        label: e.label,
        tags: e.tags ?? [],
        similarity: 0,
        source: 'search',
        properties: (e.properties ?? []).map((p: any) => ({ key: p.key, value: String(formatPropertyValue(p) ?? '') })),
        notes: e.notes ?? '',
        date: e.date ? formatLocalDate(new Date(e.date)) : null,
      }));
  }, [search, candidates]);

  const hasResults = candidates.length > 0 || searchResults.length > 0;

  return (
    <>
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold text-text-primary">
          {t('merge_choose_target')}
        </h3>
        <button onClick={onCancel} className="text-text-tertiary hover:text-text-primary">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Entity being merged */}
      <div className="px-3 py-2 mb-3 border border-accent/30 rounded bg-bg-secondary">
        <p className="text-xs text-text-secondary">{t('extracted_entity')}</p>
        <p className="text-sm font-medium text-text-primary">{entity.name}</p>
        {entity.context && (
          <p className="text-xs text-text-tertiary mt-0.5 truncate">{entity.context}</p>
        )}
      </div>

      {/* Suggestions */}
      {candidates.length > 0 && (
        <div className="mb-3">
          <p className="text-xs font-medium text-text-secondary mb-1">{t('merge_suggestions')}</p>
          {candidates.map((c) => (
            <button
              key={c.id}
              onClick={() => onSelect(c)}
              className="flex items-center w-full px-3 py-2 mb-1 text-left border border-border-default rounded hover:bg-bg-secondary group"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-text-primary truncate">{c.label}</p>
                <p className="text-xs text-text-tertiary truncate">
                  {c.tags.slice(0, 3).join(', ')}
                  {c.source === 'llm' && <span className="ml-1 text-accent">LLM</span>}
                </p>
              </div>
              <div className="shrink-0 flex items-center gap-2">
                {c.similarity > 0 && (
                  <span className="text-xs text-text-tertiary">{Math.round(c.similarity * 100)}%</span>
                )}
                <ArrowRight className="w-3.5 h-3.5 text-text-tertiary group-hover:text-text-primary" />
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Search */}
      <div className="mb-3">
        <div className="relative">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-tertiary" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('merge_search_placeholder')}
            className="w-full pl-7 pr-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
          />
        </div>
        {searchResults.length > 0 && (
          <div className="mt-1 max-h-32 overflow-y-auto">
            {searchResults.map((c) => (
              <button
                key={c.id}
                onClick={() => onSelect(c)}
                className="flex items-center w-full px-3 py-1.5 text-left hover:bg-bg-secondary text-sm"
              >
                <span className="flex-1 truncate text-text-primary">{c.label}</span>
                <ArrowRight className="w-3 h-3 text-text-tertiary shrink-0" />
              </button>
            ))}
          </div>
        )}
        {search.length >= 2 && searchResults.length === 0 && !hasResults && (
          <p className="text-xs text-text-tertiary mt-1">{t('merge_no_results')}</p>
        )}
      </div>

      {/* Create new */}
      <div className="flex gap-2 pt-2 border-t border-border-default">
        <button
          onClick={onCancel}
          className="flex-1 px-3 py-2 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
        >
          {t('cancel')}
        </button>
        <button
          onClick={onCreateNew}
          className="flex-1 px-3 py-2 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90"
        >
          {t('merge_create_new')}
        </button>
      </div>
    </>
  );
}

// ─── Step 2: Diff property-by-property ──────────────────────

function StepDiff({
  entity,
  target,
  onConfirm,
  onBack,
  onCancel,
}: {
  entity: ExtractedEntity;
  target: MatchCandidate;
  onConfirm: (selection: MergeSelection) => void;
  onBack: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('neurone');

  // Selection state
  const [useLabel, setUseLabel] = useState(false);
  const [selectedProps, setSelectedProps] = useState<Set<string>>(() => {
    // Pre-select NEW properties (not in existing)
    const existingKeys = new Set(target.properties.map((p) => p.key));
    const newKeys = (entity.properties ?? []).filter((p) => !existingKeys.has(p.key)).map((p) => p.key);
    return new Set(newKeys);
  });
  const [selectedTags, setSelectedTags] = useState<Set<string>>(() => {
    // Pre-select tags not already on the target
    const existingTags = new Set(target.tags);
    const newTags = [resolveTypeTag(entity.type), 'source:neurone'].filter((t) => !existingTags.has(t));
    return new Set(newTags);
  });
  // Changed properties: keep the existing value (default), replace it, or keep both side by side
  const [changedChoice, setChangedChoice] = useState<Record<string, 'keep' | 'replace' | 'both'>>({});
  const [useNotes, setUseNotes] = useState(!!entity.context);
  const [useDate, setUseDate] = useState(false);
  const [useGeo, setUseGeo] = useState(false);

  const toggleProp = (key: string) => {
    setSelectedProps((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag); else next.add(tag);
      return next;
    });
  };

  // Diff computation — a key may already hold several values (kept side by side)
  const existingPropMap = new Map<string, string[]>();
  for (const p of target.properties) existingPropMap.set(p.key, [...(existingPropMap.get(p.key) ?? []), p.value]);
  const newProps = (entity.properties ?? []).filter((p) => !existingPropMap.has(p.key));
  const changedProps = (entity.properties ?? []).filter((p) => {
    const existing = existingPropMap.get(p.key);
    return existing != null && !existing.includes(String(p.value ?? ''));
  });
  const allEntityTags = [resolveTypeTag(entity.type), 'source:neurone'];
  const newTags = allEntityTags.filter((t) => !target.tags.includes(t));

  const handleConfirm = () => {
    const chosen = (c: 'replace' | 'both') => changedProps.filter((p) => changedChoice[p.key] === c).map((p) => p.key);
    const properties = [...newProps.filter((p) => selectedProps.has(p.key)).map((p) => p.key), ...chosen('replace')];
    const keepBoth = chosen('both');
    onConfirm({
      label: useLabel || undefined,
      properties: properties.length > 0 ? properties : undefined,
      keepBoth: keepBoth.length > 0 ? keepBoth : undefined,
      tags: selectedTags.size > 0 ? Array.from(selectedTags) : undefined,
      notes: useNotes || undefined,
      date: useDate || undefined,
      geo: useGeo || undefined,
    });
  };

  return (
    <>
      {/* Header */}
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-semibold text-text-primary">
          {t('merge_diff_title')}
        </h3>
        <button onClick={onCancel} className="text-text-tertiary hover:text-text-primary">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Target summary */}
      <div className="px-3 py-2 mb-3 border border-border-default rounded bg-bg-secondary">
        <p className="text-xs text-text-secondary">{t('merge_into')}</p>
        <p className="text-sm font-medium text-text-primary">{target.label}</p>
      </div>

      {/* Diff sections */}
      <div className="space-y-2 mb-3 max-h-64 overflow-y-auto">
        {/* Label */}
        {entity.name !== target.label && (
          <label className="flex items-start gap-2 px-2 py-1.5 rounded hover:bg-bg-secondary cursor-pointer">
            <input type="checkbox" checked={useLabel} onChange={() => setUseLabel(!useLabel)} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-text-secondary">{t('label')}</p>
              <p className="text-xs text-text-tertiary line-through">{target.label}</p>
              <p className="text-xs text-text-primary">{entity.name}</p>
            </div>
          </label>
        )}

        {/* New properties */}
        {newProps.length > 0 && (
          <div>
            <p className="text-xs font-medium text-text-secondary px-2 mb-1">{t('merge_new_properties')}</p>
            {newProps.map((p) => (
              <label key={p.key} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-bg-secondary cursor-pointer">
                <input type="checkbox" checked={selectedProps.has(p.key)} onChange={() => toggleProp(p.key)} className="shrink-0" />
                <span className="text-xs text-text-primary">{p.key}: <span className="font-medium">{p.value}</span></span>
                <span className="text-[10px] text-accent ml-auto shrink-0">{t('merge_new')}</span>
              </label>
            ))}
          </div>
        )}

        {/* Changed properties */}
        {changedProps.length > 0 && (
          <div>
            <p className="text-xs font-medium text-text-secondary px-2 mb-1">{t('merge_changed_properties')}</p>
            {changedProps.map((p) => {
              const choice = changedChoice[p.key] ?? 'keep';
              return (
                <div key={p.key} className="flex items-start gap-2 px-2 py-1 rounded hover:bg-bg-secondary">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-text-secondary">{p.key}</p>
                    <p className={`text-xs text-text-tertiary truncate${choice === 'replace' ? ' line-through' : ''}`}>
                      {existingPropMap.get(p.key)?.join(' / ')}
                    </p>
                    <p className={`text-xs truncate${choice === 'keep' ? ' text-text-tertiary line-through' : ' text-text-primary'}`}>{p.value}</p>
                  </div>
                  <select
                    value={choice}
                    onChange={(e) => setChangedChoice((prev) => ({ ...prev, [p.key]: e.target.value as 'keep' | 'replace' | 'both' }))}
                    className="shrink-0 px-1.5 py-1 text-xs rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent"
                  >
                    <option value="keep">{t('merge_prop_keep')}</option>
                    <option value="replace">{t('merge_prop_replace')}</option>
                    <option value="both">{t('merge_prop_both')}</option>
                  </select>
                </div>
              );
            })}
          </div>
        )}

        {/* Tags */}
        {newTags.length > 0 && (
          <div>
            <p className="text-xs font-medium text-text-secondary px-2 mb-1">{t('merge_new_tags')}</p>
            {newTags.map((tag) => (
              <label key={tag} className="flex items-center gap-2 px-2 py-1 rounded hover:bg-bg-secondary cursor-pointer">
                <input type="checkbox" checked={selectedTags.has(tag)} onChange={() => toggleTag(tag)} className="shrink-0" />
                <span className="text-xs text-text-primary">{tag}</span>
                <span className="text-[10px] text-accent ml-auto shrink-0">{t('merge_new')}</span>
              </label>
            ))}
          </div>
        )}

        {/* Notes */}
        {entity.context && (
          <label className="flex items-start gap-2 px-2 py-1.5 rounded hover:bg-bg-secondary cursor-pointer">
            <input type="checkbox" checked={useNotes} onChange={() => setUseNotes(!useNotes)} className="mt-0.5 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-text-secondary">{t('merge_append_notes')}</p>
              <p className="text-xs text-text-tertiary truncate">{entity.context}</p>
            </div>
          </label>
        )}

        {/* Date */}
        {entity.date && (
          <label className="flex items-center gap-2 px-2 py-1 rounded hover:bg-bg-secondary cursor-pointer">
            <input type="checkbox" checked={useDate} onChange={() => setUseDate(!useDate)} className="shrink-0" />
            <span className="text-xs text-text-primary">{t('date')}: {entity.date}</span>
            {target.date && <span className="text-xs text-text-tertiary ml-auto">({t('merge_replaces')} {target.date})</span>}
          </label>
        )}

        {/* Geo */}
        {entity.geo && (
          <label className="flex items-center gap-2 px-2 py-1 rounded hover:bg-bg-secondary cursor-pointer">
            <input type="checkbox" checked={useGeo} onChange={() => setUseGeo(!useGeo)} className="shrink-0" />
            <span className="text-xs text-text-primary">{t('geo')}: {entity.geo.lat.toFixed(3)}, {entity.geo.lng.toFixed(3)}</span>
          </label>
        )}
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-2 border-t border-border-default">
        <button
          onClick={onBack}
          className="px-3 py-2 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
        >
          {t('back')}
        </button>
        <button
          onClick={onCancel}
          className="flex-1 px-3 py-2 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
        >
          {t('cancel')}
        </button>
        <button
          onClick={handleConfirm}
          className="flex-1 px-3 py-2 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90 flex items-center justify-center gap-1"
        >
          <Check className="w-3 h-3" />
          {t('merge_confirm')}
        </button>
      </div>
    </>
  );
}

// ─── Main dialog ────────────────────────────────────────────

export function MergeDialog({
  entity,
  candidates,
  onMerge,
  onCreateNew,
  onCancel,
}: MergeDialogProps) {
  const [step, setStep] = useState<'choose' | 'diff'>('choose');
  const [selectedTarget, setSelectedTarget] = useState<MatchCandidate | null>(null);

  const handleSelect = (candidate: MatchCandidate) => {
    setSelectedTarget(candidate);
    setStep('diff');
  };

  const handleConfirm = (selection: MergeSelection) => {
    if (selectedTarget) {
      onMerge(selectedTarget.id, selection);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-md p-4">
        {step === 'choose' ? (
          <StepChoose
            entity={entity}
            candidates={candidates}
            onSelect={handleSelect}
            onCreateNew={onCreateNew}
            onCancel={onCancel}
          />
        ) : selectedTarget ? (
          <StepDiff
            entity={entity}
            target={selectedTarget}
            onConfirm={handleConfirm}
            onBack={() => setStep('choose')}
            onCancel={onCancel}
          />
        ) : null}
      </div>
    </div>
  );
}

export type { MatchCandidate, MergeDialogProps };
