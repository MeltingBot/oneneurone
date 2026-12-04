// ─── Report Section Assist ──────────────────────────────────
//
// Per-section regenerate button via report:sectionActions slot.

import { useState, useRef } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { RefreshCw, AlertCircle, X } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { getHostAPI } from '../hostAPI.ts';
import { regenerateSection } from '../services/reportService.ts';
import { isAbortError, errorMessage } from '../services/providerError.ts';
import type { ReportSectionPluginProps } from 'zeroneurone-app/src/types/plugins.ts';

export function ReportSectionAssist({ sectionId, dossierId }: ReportSectionPluginProps) {
  const { t } = useTranslation('neurone');
  const { useReportStore } = getHostAPI().stores;
  const mode = useNeuroneStore((s) => s.mode);
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const currentReport = useReportStore((s: any) => s.currentReport);
  const updateSection = useReportStore((s: any) => s.updateSection);

  const [regenerating, setRegenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | undefined>(undefined);

  if (mode !== 'one' || !synapseConfig || !currentReport) return null;

  const section = currentReport.sections.find((s: any) => s.id === sectionId);
  if (!section) return null;

  const handleRegenerate = async () => {
    setRegenerating(true);
    setError(null);
    abortRef.current = new AbortController();

    const otherSections = currentReport.sections.filter((s: any) => s.id !== sectionId);

    try {
      const newContent = await regenerateSection(
        synapseConfig,
        dossierId,
        section,
        otherSections,
        () => {},
        abortRef.current.signal,
      );
      await updateSection(sectionId, { content: newContent });
    } catch (err) {
      if (!isAbortError(err)) {
        console.error('[neurone] Section regeneration failed:', err);
        setError(errorMessage(err));
      }
    } finally {
      setRegenerating(false);
    }
  };

  return (
    <span className="relative inline-flex items-center">
      <button
        onClick={() => void handleRegenerate()}
        disabled={regenerating}
        className="p-1 text-text-tertiary hover:text-text-primary disabled:opacity-50"
        title={t('regenerate_section')}
      >
        <RefreshCw className={`w-3.5 h-3.5 ${regenerating ? 'animate-spin' : ''}`} />
      </button>
      {error && (
        <div
          className="absolute right-0 top-full z-50 mt-1 px-3 py-2 border border-border-default rounded bg-bg-primary text-left"
          style={{ width: 288 }}
        >
          <div className="flex items-center gap-1.5 text-xs font-medium text-error">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="flex-1">{t('section_regen_failed')}</span>
            <button
              onClick={() => setError(null)}
              className="text-text-tertiary hover:text-text-primary"
              title={t('close')}
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          <p className="text-xs text-text-secondary mt-1 whitespace-pre-line break-words">{error}</p>
        </div>
      )}
    </span>
  );
}
