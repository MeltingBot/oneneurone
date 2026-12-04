// ─── Report Generation Preview ──────────────────────────────
//
// Full-screen modal showing streaming report generation.
// Insert or cancel after generation completes.

import { useTranslation } from '../hooks/useTranslation.ts';
import { X, Check, Loader2, AlertCircle } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { insertSectionsToReport } from '../services/reportService.ts';

interface ReportGenerationPreviewProps {
  onClose: () => void;
}

export function ReportGenerationPreview({ onClose }: ReportGenerationPreviewProps) {
  const { t } = useTranslation('neurone');
  const reportLabel = useNeuroneStore((s) => s.reportLabel);
  const reportGenerating = useNeuroneStore((s) => s.reportGenerating);
  const reportStreamingContent = useNeuroneStore((s) => s.reportStreamingContent);
  const reportGeneratedSections = useNeuroneStore((s) => s.reportGeneratedSections);
  const reportError = useNeuroneStore((s) => s.reportError);
  const reportTrim = useNeuroneStore((s) => s.contextTrims.report);

  const registerLabel = reportLabel ?? '';
  const isComplete = !reportGenerating && reportGeneratedSections !== null;
  const hasError = !reportGenerating && reportError !== null;

  const handleInsert = async () => {
    if (!reportGeneratedSections) return;
    await insertSectionsToReport(reportGeneratedSections);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/50">
      <div className="flex flex-col m-4 bg-bg-primary border border-border-default rounded shadow-lg flex-1 min-h-0">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-2 border-b border-border-default shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-text-primary">
              {t('generation')} — {registerLabel}
            </span>
            {reportGenerating && (
              <Loader2 className="w-3.5 h-3.5 text-text-tertiary animate-spin" />
            )}
          </div>
          <button
            onClick={onClose}
            className="text-text-tertiary hover:text-text-primary"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Streaming content */}
        <div className="flex-1 overflow-y-auto p-4 min-h-0">
          {reportTrim && (
            <div className="flex items-start gap-2 mb-3">
              <p className="flex-1 text-xs text-warning">
                {t('context_trimmed', { omitted: reportTrim.omitted, total: reportTrim.total })}
              </p>
              <button
                onClick={() => useNeuroneStore.getState().setContextTrim('report', null)}
                className="text-text-tertiary hover:text-text-primary shrink-0"
                title={t('close')}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
          <pre className="text-sm text-text-primary whitespace-pre-wrap break-words font-mono leading-relaxed">
            {reportStreamingContent || (!hasError && (
              <span className="text-text-tertiary">{t('generating')}</span>
            ))}
            {reportGenerating && (
              <span className="inline-block w-1.5 h-3.5 bg-text-primary ml-0.5 animate-pulse" />
            )}
          </pre>
          {hasError && (
            <div className="mt-3 px-3 py-2 border border-border-default rounded bg-error/5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-error">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                {t('generation_failed')}
              </div>
              <p className="text-xs text-text-secondary mt-1 whitespace-pre-line break-words">{reportError}</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-4 py-2 border-t border-border-default shrink-0">
          <button
            onClick={onClose}
            className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
          >
            {t('cancel')}
          </button>
          {isComplete && (
            <button
              onClick={() => void handleInsert()}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90"
            >
              <Check className="w-3 h-3" />
              {t('insert_in_report')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
