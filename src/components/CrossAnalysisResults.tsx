// ─── Cross-Analysis Results ─────────────────────────────────
//
// Displays cross-analysis results in two tabs:
// "Entites communes" (entity matches) and "Patterns".

import { useState } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import {
  Tag, Hash, Type, X, Copy, Check,
  Fingerprint, Building2, Clock, Target, Network, TriangleAlert,
} from 'lucide-react';
import type {
  CrossEntityMatch,
  CrossPattern,
  EntityMatchType,
  CrossPatternType,
} from '../types/neurone.ts';

// ─── Match type config ──────────────────────────────────────

const MATCH_TYPE_ICONS: Record<EntityMatchType, typeof Tag> = {
  label: Type,
  property: Hash,
  tag: Tag,
};

const MATCH_TYPE_KEYS: Record<EntityMatchType, string> = {
  label: 'cross_match_label',
  property: 'cross_match_property',
  tag: 'cross_match_tag',
};

// ─── Pattern type config ────────────────────────────────────

const PATTERN_TYPE_ICONS: Record<CrossPatternType, typeof Fingerprint> = {
  common_modop: Fingerprint,
  structural_parallel: Building2,
  temporal_correlation: Clock,
  common_target: Target,
  shared_network: Network,
};

const PATTERN_TYPE_KEYS: Record<CrossPatternType, string> = {
  common_modop: 'cross_pattern_modop',
  structural_parallel: 'cross_pattern_structural',
  temporal_correlation: 'cross_pattern_temporal',
  common_target: 'cross_pattern_target',
  shared_network: 'cross_pattern_network',
};

// Large dossiers give thousands of matches, some with thousands of elements
const MATCHES_PAGE = 100;
const ENTITIES_SHOWN = 8;

// ─── Clipboard formatting ────────────────────────────────────

function formatEntityMatchesText(matches: CrossEntityMatch[], t: (key: string) => string): string {
  const lines: string[] = ['# ' + t('cross_entity_matches'), ''];

  const grouped = new Map<EntityMatchType, CrossEntityMatch[]>();
  for (const m of matches) {
    if (!grouped.has(m.type)) grouped.set(m.type, []);
    grouped.get(m.type)!.push(m);
  }

  for (const [type, items] of grouped) {
    lines.push(`## ${t(MATCH_TYPE_KEYS[type])}`);
    for (const m of items) {
      const entities = m.entities.map((e) => `${e.label} (${e.dossierName})`).join(' ~ ');
      if (m.type === 'label') {
        const pct = m.similarity < 1 ? ` — ${Math.round(m.similarity * 100)}%` : '';
        lines.push(`- ${entities}${pct}`);
      } else {
        lines.push(`- ${m.matchKey}: ${m.matchValue}`);
        lines.push(`  ${entities}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

function formatPatternsText(patterns: CrossPattern[], t: (key: string) => string): string {
  const lines: string[] = ['# ' + t('cross_patterns'), ''];

  for (const p of patterns) {
    const typeLabel = t(PATTERN_TYPE_KEYS[p.type]);
    const source = p.source === 'algorithmic' ? t('impulse_source_graph') : t('impulse_source_ai');
    lines.push(`## ${typeLabel} (${source})`);
    lines.push(`**${p.title}**`);
    lines.push(p.description);
    if (p.involvedDossiers.length > 0) {
      const invs = p.involvedDossiers.map((inv) => inv.dossierName).join(', ');
      lines.push(`Enquetes: ${invs}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

// ─── Component ──────────────────────────────────────────────

type ResultTab = 'entities' | 'patterns';

interface CrossAnalysisResultsProps {
  entityMatches: CrossEntityMatch[];
  patterns: CrossPattern[];
  onDismissMatch: (id: string) => void;
  onDismissPattern: (id: string) => void;
  /** Model's observations left out by the checks (one dossier cited only) */
  discardedPatterns?: number;
}

export function CrossAnalysisResults({
  entityMatches,
  patterns,
  onDismissMatch,
  onDismissPattern,
  discardedPatterns,
}: CrossAnalysisResultsProps) {
  const { t } = useTranslation('neurone');
  const [tab, setTab] = useState<ResultTab>('entities');
  const [copied, setCopied] = useState(false);
  const [shownMatches, setShownMatches] = useState(MATCHES_PAGE);

  const activeMatches = entityMatches.filter((m) => !m.dismissed);
  const activePatterns = patterns.filter((p) => !p.dismissed);

  const handleCopy = () => {
    const text = tab === 'entities'
      ? formatEntityMatchesText(activeMatches, t)
      : formatPatternsText(activePatterns, t);
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Tabs */}
      <div className="flex items-center border-b border-border-default shrink-0">
        <button
          onClick={() => setTab('entities')}
          className={`flex-1 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
            tab === 'entities'
              ? 'border-accent text-text-primary'
              : 'border-transparent text-text-tertiary hover:text-text-secondary'
          }`}
        >
          {t('cross_entity_matches')} ({activeMatches.length})
        </button>
        <button
          onClick={() => setTab('patterns')}
          className={`flex-1 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
            tab === 'patterns'
              ? 'border-accent text-text-primary'
              : 'border-transparent text-text-tertiary hover:text-text-secondary'
          }`}
        >
          {t('cross_patterns')} ({activePatterns.length})
        </button>
        <button
          onClick={handleCopy}
          className="px-2 py-2 text-text-tertiary hover:text-text-secondary border-b-2 border-transparent shrink-0"
          title={t('copy')}
        >
          {copied
            ? <Check className="w-3.5 h-3.5 text-success" />
            : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto min-h-0 p-3">
        {tab === 'entities' ? (
          activeMatches.length === 0 ? (
            <p className="text-xs text-text-tertiary text-center mt-4">
              {t('cross_no_matches')}
            </p>
          ) : (
            <div className="space-y-2">
              {activeMatches.slice(0, shownMatches).map((match) => (
                <EntityMatchCard
                  key={match.id}
                  match={match}
                  onDismiss={() => onDismissMatch(match.id)}
                />
              ))}
              {activeMatches.length > shownMatches && (
                <button
                  onClick={() => setShownMatches((n) => n + MATCHES_PAGE)}
                  className="w-full px-3 py-1.5 text-xs text-text-secondary hover:text-text-primary hover:bg-bg-secondary rounded"
                >
                  {t('cross_show_more', { count: Math.min(MATCHES_PAGE, activeMatches.length - shownMatches), total: activeMatches.length - shownMatches })}
                </button>
              )}
            </div>
          )
        ) : (
          activePatterns.length === 0 ? (
            <p className="text-xs text-text-tertiary text-center mt-4">
              {t('cross_no_patterns')}
            </p>
          ) : (
            <div className="space-y-2">
              {activePatterns.map((pattern) => (
                <PatternCard
                  key={pattern.id}
                  pattern={pattern}
                  onDismiss={() => onDismissPattern(pattern.id)}
                />
              ))}
              {discardedPatterns ? (
                <p className="text-xs text-text-tertiary">
                  {t('cross_discarded', { count: discardedPatterns })}
                </p>
              ) : null}
            </div>
          )
        )}
      </div>
    </div>
  );
}

// ─── Entity Match Card ──────────────────────────────────────

function EntityMatchCard({
  match,
  onDismiss,
}: {
  match: CrossEntityMatch;
  onDismiss: () => void;
}) {
  const { t } = useTranslation('neurone');
  const Icon = MATCH_TYPE_ICONS[match.type];
  const pct = Math.round(match.similarity * 100);

  return (
    <div className="border border-border-default rounded p-2.5">
      <div className="flex items-start gap-2">
        <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0 text-accent" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className="text-[10px] font-semibold uppercase text-accent">
              {t(MATCH_TYPE_KEYS[match.type])}
            </span>
            {match.type === 'label' && pct < 100 && (
              <span className="text-[10px] text-text-tertiary">{pct}%</span>
            )}
          </div>

          {match.type !== 'label' && (
            <p className="text-xs text-text-secondary mb-1">
              {match.matchKey}: {match.matchValue}
            </p>
          )}

          <div className="space-y-1">
            {match.entities.slice(0, ENTITIES_SHOWN).map((entity, i) => (
              <div
                key={`${i}-${entity.elementId}`}
                className="flex items-center gap-1.5"
              >
                <span className="text-[10px] px-1.5 py-0.5 bg-bg-tertiary text-text-secondary rounded shrink-0">
                  {entity.dossierName}
                </span>
                <span className="text-sm text-text-primary truncate">
                  {entity.label}
                </span>
              </div>
            ))}
            {match.entities.length > ENTITIES_SHOWN && (
              <p className="text-xs text-text-tertiary">
                {t('cross_more_entities', { count: match.entities.length - ENTITIES_SHOWN })}
              </p>
            )}
          </div>
        </div>

        <button
          onClick={onDismiss}
          className="p-1 text-text-tertiary hover:text-text-primary shrink-0"
          title={t('cross_dismiss')}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}

// ─── Pattern Card ───────────────────────────────────────────

function PatternCard({
  pattern,
  onDismiss,
}: {
  pattern: CrossPattern;
  onDismiss: () => void;
}) {
  const { t } = useTranslation('neurone');
  const Icon = PATTERN_TYPE_ICONS[pattern.type];

  return (
    <div className="border border-border-default rounded p-2.5">
      <div className="flex items-start gap-2">
        <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0 text-warning" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className="text-[10px] font-semibold uppercase text-warning">
              {t(PATTERN_TYPE_KEYS[pattern.type])}
            </span>
            <span className="text-[10px] text-text-tertiary">
              {pattern.source === 'algorithmic' ? t('impulse_source_graph') : t('impulse_source_ai')}
            </span>
          </div>
          <p className="text-sm font-semibold text-text-primary leading-snug">
            {pattern.title}
          </p>
          <p className="text-xs text-text-secondary leading-relaxed mt-0.5">
            {pattern.description}
          </p>

          {pattern.involvedDossiers.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {pattern.involvedDossiers.map((inv, i) => (
                <span
                  key={`${i}-${inv.dossierId}`}
                  className="text-[10px] px-1.5 py-0.5 bg-bg-tertiary text-text-secondary rounded"
                >
                  {inv.dossierName}
                  {inv.relevantLabels.length > 0 && (
                    <span className="text-text-tertiary">
                      {' '}({inv.relevantLabels.slice(0, 3).join(', ')}{inv.relevantLabels.length > 3 ? '...' : ''})
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}

          {pattern.checks && (
            <div className="mt-1.5 space-y-0.5">
              {pattern.checks.unknownLabels && (
                <p className="flex items-start gap-1 text-xs text-text-secondary">
                  <TriangleAlert className="w-3 h-3 mt-0.5 shrink-0" />
                  {t('cross_check_unknown', { labels: pattern.checks.unknownLabels.join(', ') })}
                </p>
              )}
              {pattern.checks.onlyCommonHubs && (
                <p className="flex items-start gap-1 text-xs text-text-secondary">
                  <TriangleAlert className="w-3 h-3 mt-0.5 shrink-0" />
                  {t('cross_check_hubs')}
                </p>
              )}
            </div>
          )}
        </div>

        <button
          onClick={onDismiss}
          className="p-1 text-text-tertiary hover:text-text-primary shrink-0"
          title={t('cross_dismiss')}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
