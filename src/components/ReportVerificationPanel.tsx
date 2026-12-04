// ─── Report Verification Panel ──────────────────────────────
//
// Modal view showing verification warnings grouped by section.

import { useTranslation } from '../hooks/useTranslation.ts';
import { useState } from 'react';
import { AlertCircle, AlertTriangle, Info, X, CheckCircle, ShieldCheck, Copy, Check } from 'lucide-react';
import type { VerificationWarning } from '../types/neurone.ts';

interface ReportVerificationPanelProps {
  warnings: VerificationWarning[];
  onDismiss: () => void;
}

const SEVERITY_ICONS = {
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info,
} as const;

const SEVERITY_BG = {
  error: 'bg-error/10',
  warning: 'bg-warning/10',
  info: 'bg-bg-tertiary',
} as const;

const SEVERITY_TEXT = {
  error: 'text-error',
  warning: 'text-warning',
  info: 'text-text-tertiary',
} as const;

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;

function groupBySection(warnings: VerificationWarning[]): { section: string; items: VerificationWarning[] }[] {
  const map = new Map<string, VerificationWarning[]>();
  for (const w of warnings) {
    const key = w.section || '-';
    const list = map.get(key) ?? [];
    list.push(w);
    map.set(key, list);
  }
  // Sort groups: sections with errors first, then warnings, then info
  return [...map.entries()]
    .map(([section, items]) => ({ section, items }))
    .sort((a, b) => {
      const aMax = Math.min(...a.items.map((w) => SEVERITY_ORDER[w.severity]));
      const bMax = Math.min(...b.items.map((w) => SEVERITY_ORDER[w.severity]));
      return aMax - bMax;
    });
}

function SectionSeverityDot({ items }: { items: VerificationWarning[] }) {
  const hasError = items.some((w) => w.severity === 'error');
  const hasWarning = items.some((w) => w.severity === 'warning');
  const color = hasError ? 'bg-error' : hasWarning ? 'bg-warning' : 'bg-text-tertiary';
  return <span className={`w-1.5 h-1.5 rounded-full ${color} shrink-0`} />;
}

function warningsToMarkdown(warnings: VerificationWarning[], t: (k: string) => string): string {
  if (warnings.length === 0) return `# ${t('report_verification')}\n\n${t('report_compliant')}`;
  const grouped = groupBySection(warnings);
  const lines: string[] = [`# ${t('report_verification')}`, ''];
  for (const { section, items } of grouped) {
    lines.push(`## ${section}`, '');
    for (const w of items) {
      const sev = t('severity_' + w.severity).toUpperCase();
      lines.push(`- **[${sev}]** ${w.message}`);
      if (w.suggestion) lines.push(`  - ${w.suggestion}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function ReportVerificationPanel({ warnings, onDismiss }: ReportVerificationPanelProps) {
  const { t } = useTranslation('neurone');
  const [copied, setCopied] = useState(false);
  const errorCount = warnings.filter((w) => w.severity === 'error').length;
  const warningCount = warnings.filter((w) => w.severity === 'warning').length;
  const infoCount = warnings.filter((w) => w.severity === 'info').length;

  const grouped = groupBySection(warnings);
  const isClean = warnings.length === 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="flex flex-col bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-2xl max-h-[80vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default shrink-0">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-text-secondary" />
            <span className="text-sm font-semibold text-text-primary">{t('report_verification')}</span>
          </div>
          <button onClick={onDismiss} className="text-text-tertiary hover:text-text-primary p-0.5">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary bar */}
        <div className="flex items-center gap-4 px-4 py-2.5 bg-bg-secondary border-b border-border-default shrink-0">
          {isClean ? (
            <div className="flex items-center gap-2">
              <CheckCircle className="w-3.5 h-3.5 text-success" />
              <span className="text-xs font-medium text-success">{t('no_issues_detected')}</span>
            </div>
          ) : (
            <>
              <span className="text-xs text-text-secondary">
                {t('issues_found', { count: warnings.length })}
              </span>
              <div className="flex items-center gap-3">
                {errorCount > 0 && (
                  <span className="flex items-center gap-1 text-xs text-error">
                    <AlertCircle className="w-3 h-3" />
                    {errorCount} {t('severity_error').toLowerCase()}
                  </span>
                )}
                {warningCount > 0 && (
                  <span className="flex items-center gap-1 text-xs text-warning">
                    <AlertTriangle className="w-3 h-3" />
                    {warningCount} {t('severity_warning').toLowerCase()}
                  </span>
                )}
                {infoCount > 0 && (
                  <span className="flex items-center gap-1 text-xs text-text-tertiary">
                    <Info className="w-3 h-3" />
                    {infoCount} {t('severity_info').toLowerCase()}
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto min-h-0">
          {isClean ? (
            <div className="flex items-center justify-center py-12">
              <span className="text-sm text-text-tertiary">{t('report_compliant')}</span>
            </div>
          ) : (
            <div className="divide-y divide-border-default">
              {grouped.map(({ section, items }) => (
                <div key={section} className="px-4 py-3">
                  {/* Section title */}
                  <div className="flex items-center gap-2 mb-2">
                    <SectionSeverityDot items={items} />
                    <span className="text-xs font-semibold text-text-primary uppercase tracking-wide">{section}</span>
                    <span className="text-[10px] text-text-tertiary">
                      {items.length} point{items.length > 1 ? 's' : ''}
                    </span>
                  </div>
                  {/* Warnings */}
                  <div className="space-y-2 ml-3.5">
                    {items.map((w, i) => {
                      const Icon = SEVERITY_ICONS[w.severity];
                      return (
                        <div key={i} className={`rounded p-2.5 ${SEVERITY_BG[w.severity]}`}>
                          <div className="flex items-start gap-2">
                            <Icon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${SEVERITY_TEXT[w.severity]}`} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 mb-0.5">
                                <span className={`text-[10px] font-semibold uppercase ${SEVERITY_TEXT[w.severity]}`}>
                                  {t('severity_' + w.severity)}
                                </span>
                              </div>
                              <p className="text-xs text-text-primary leading-relaxed whitespace-pre-line break-words">{w.message}</p>
                              {w.suggestion && (
                                <p className="text-xs text-text-secondary leading-relaxed mt-1.5 border-t border-border-default pt-1.5">
                                  {w.suggestion}
                                </p>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-2.5 border-t border-border-default shrink-0">
          <button
            onClick={() => {
              const md = warningsToMarkdown(warnings, t);
              navigator.clipboard.writeText(md).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              });
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-secondary"
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copied ? t('copied') : t('copy_markdown')}
          </button>
          <button
            onClick={onDismiss}
            className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
          >
            {t('close')}
          </button>
        </div>
      </div>
    </div>
  );
}
