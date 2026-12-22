// ─── Report Assist ──────────────────────────────────────────
//
// Toolbar button injected in ZN's report panel via report:toolbar slot.
// Dropdown with 5 native registers + analyst-defined templates + verify.
// Selecting a target opens an options step (free-form instructions)
// before generation.

import { useState, useRef, useEffect } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { Sparkles, ChevronDown, ShieldCheck, Loader2, Settings2, X } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { getHostAPI } from '../hostAPI.ts';
import { isRemoteEndpoint } from '../services/endpointLocality.ts';
import { isAbortError, errorMessage } from '../services/providerError.ts';
import { buildGraphContext } from '../services/contextBuilderService.ts';
import { getDialoguePrefs, saveDialoguePrefs } from '../db/neuroneDb.ts';
import { generateReport, verifyReport, getRegisterLabels, reportMaterialPreview, PartialReportError } from '../services/reportService.ts';
import { ReportGenerationPreview } from './ReportGenerationPreview.tsx';
import { ReportVerificationPanel } from './ReportVerificationPanel.tsx';
import { ReportTemplateManager } from './ReportTemplateManager.tsx';
import { ContextPreview } from './ContextPreview.tsx';
import type { ReportToolbarPluginProps } from 'zeroneurone-app/src/types/plugins.ts';
import type { ReportRegister, ReportTarget, GraphContext } from '../types/neurone.ts';

const REGISTERS: ReportRegister[] = ['judicial', 'intelligence', 'corporate', 'journalistic', 'cert'];

function targetLabel(target: ReportTarget): string {
  return typeof target === 'string' ? getRegisterLabels()[target] : target.name;
}

const REPORT_LENGTHS = ['short', 'standard', 'detailed'] as const;

export function ReportAssist({ dossierId }: ReportToolbarPluginProps) {
  const { t } = useTranslation('neurone');
  const { useReportStore } = getHostAPI().stores;
  const mode = useNeuroneStore((s) => s.mode);
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const currentReport = useReportStore((s: any) => s.currentReport);
  const reportGenerating = useNeuroneStore((s) => s.reportGenerating);
  const reportVerifying = useNeuroneStore((s) => s.reportVerifying);
  const reportVerificationWarnings = useNeuroneStore((s) => s.reportVerificationWarnings);
  const reportTemplates = useNeuroneStore((s) => s.reportTemplates);

  const [showDropdown, setShowDropdown] = useState(false);
  const [showGenerationPreview, setShowGenerationPreview] = useState(false);
  const [showTemplateManager, setShowTemplateManager] = useState(false);
  const [optionsTarget, setOptionsTarget] = useState<ReportTarget | null>(null);
  const [instructions, setInstructions] = useState('');
  const reportLength = useNeuroneStore((s) => s.reportLength);
  const [contextPreviewData, setContextPreviewData] = useState<{
    context: GraphContext;
    /** Large dossier: the material sent instead of the context */
    material: { text: string; requests: number; tokenTotal: number } | null;
    target: ReportTarget;
    instructions: string;
  } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // The generation running: cancelling the preview stops its requests
  const generationRef = useRef<AbortController | null>(null);

  // Leaving the report stops the generation too
  useEffect(() => () => generationRef.current?.abort(), []);

  // Load analyst templates once (Mode One only)
  useEffect(() => {
    if (mode === 'one') {
      void useNeuroneStore.getState().loadReportTemplates();
    }
  }, [mode]);

  // Close dropdown on click outside
  useEffect(() => {
    if (!showDropdown) return;
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showDropdown]);

  // Hide in mode zero, without config, or without report
  if (mode !== 'one' || !synapseConfig || !currentReport) return null;

  // The dossier's last report instructions come back with each report
  const handleSelectTarget = async (target: ReportTarget) => {
    setShowDropdown(false);
    const saved = await getDialoguePrefs(dossierId).catch(() => undefined);
    setInstructions(saved?.reportInstructions ?? '');
    setOptionsTarget(target);
  };

  const handleConfirmOptions = async () => {
    if (!optionsTarget) return;
    const target = optionsTarget;
    const instr = instructions;
    setOptionsTarget(null);
    void saveDialoguePrefs({ dossierId, reportInstructions: instr }).catch((err: unknown) => {
      console.warn('[OneNeurone] report instructions not saved:', err);
    });

    // Cloud + preview → show ContextPreview first
    const cloudPreview = useNeuroneStore.getState().cloudPreviewEnabled;
    if (isRemoteEndpoint(synapseConfig) && cloudPreview) {
      const context = buildGraphContext(dossierId, 'query');
      const material = await reportMaterialPreview(synapseConfig, dossierId, target, instr);
      setContextPreviewData({ context, material, target, instructions: instr });
      return;
    }

    startGeneration(target, instr);
  };

  const stopGeneration = () => {
    generationRef.current?.abort();
    generationRef.current = null;
  };

  const startGeneration = (target: ReportTarget, instr: string) => {
    stopGeneration();
    const controller = new AbortController();
    generationRef.current = controller;
    // A stopped generation writes nothing more to the preview
    const current = () => generationRef.current === controller;
    const store = useNeuroneStore.getState();
    store.setReportLabel(targetLabel(target));
    store.setReportGenerating(true);
    store.clearReportStreamingContent();
    store.setReportError(null);
    store.setReportGeneratedSections(null);
    store.setContextTrim('report', null);
    setShowGenerationPreview(true);

    void generateReport(
      synapseConfig,
      dossierId,
      target,
      (chunk) => { if (current()) useNeuroneStore.getState().appendReportStreamingContent(chunk); },
      controller.signal,
      instr,
    ).then((sections) => {
      if (!current()) return;
      generationRef.current = null;
      useNeuroneStore.getState().setReportGeneratedSections(sections);
      useNeuroneStore.getState().setReportGenerating(false);
    }).catch((err) => {
      if (!current()) return;
      generationRef.current = null;
      // Stopped midway (error or stop): the sections already written can still be inserted
      const partial = err instanceof PartialReportError;
      const reason = partial ? err.reason : err;
      if (partial) useNeuroneStore.getState().setReportGeneratedSections(err.sections);
      if (!isAbortError(reason)) {
        console.error('[neurone] Report generation failed:', reason);
        useNeuroneStore.getState().setReportError(errorMessage(reason));
      }
      useNeuroneStore.getState().setReportGenerating(false);
    });
  };

  const handleVerify = async () => {
    setShowDropdown(false);
    if (!currentReport || currentReport.sections.length === 0) return;

    const store = useNeuroneStore.getState();
    store.setReportVerifying(true);
    store.setReportVerificationWarnings(null);

    try {
      const warnings = await verifyReport(
        synapseConfig,
        dossierId,
        currentReport.sections,
      );
      useNeuroneStore.getState().setReportVerificationWarnings(warnings);
    } catch (err) {
      useNeuroneStore.getState().setReportVerificationWarnings([{
        severity: 'error',
        section: '-',
        message: errorMessage(err),
      }]);
    } finally {
      useNeuroneStore.getState().setReportVerifying(false);
    }
  };

  return (
    <>
      <div className="relative" ref={dropdownRef}>
        <button
          onClick={() => setShowDropdown(!showDropdown)}
          disabled={reportGenerating || reportVerifying}
          className="flex items-center gap-1 px-2 py-1 text-xs text-text-secondary hover:text-text-primary disabled:opacity-50"
          title={t('generate_with_neurone')}
        >
          <Sparkles className="w-4 h-4" />
          <ChevronDown className={`w-3 h-3 transition-transform ${showDropdown ? 'rotate-180' : ''}`} />
        </button>

        {showDropdown && (
          <div className="absolute right-0 top-full mt-1 w-52 bg-bg-primary border border-border-default rounded shadow-lg z-10">
            {REGISTERS.map((reg) => (
              <button
                key={reg}
                onClick={() => void handleSelectTarget(reg)}
                className="w-full text-left px-3 py-1.5 text-xs text-text-primary hover:bg-bg-secondary"
              >
                {getRegisterLabels()[reg]}
              </button>
            ))}
            {reportTemplates.length > 0 && (
              <>
                <div className="border-t border-border-default" />
                <p className="px-3 pt-1.5 pb-0.5 text-xs text-text-tertiary uppercase tracking-wider">
                  {t('custom_templates')}
                </p>
                {reportTemplates.map((tpl) => (
                  <button
                    key={tpl.id}
                    onClick={() => void handleSelectTarget(tpl)}
                    className="w-full text-left px-3 py-1.5 text-xs text-text-primary hover:bg-bg-secondary truncate"
                  >
                    {tpl.name}
                  </button>
                ))}
              </>
            )}
            <div className="border-t border-border-default" />
            <button
              onClick={() => {
                setShowDropdown(false);
                setShowTemplateManager(true);
              }}
              className="w-full text-left px-3 py-1.5 text-xs text-text-secondary hover:bg-bg-secondary flex items-center gap-1.5"
            >
              <Settings2 className="w-3 h-3" />
              {t('manage_templates')}
            </button>
            <div className="border-t border-border-default" />
            <button
              onClick={() => void handleVerify()}
              disabled={currentReport.sections.length === 0}
              className="w-full text-left px-3 py-1.5 text-xs text-text-primary hover:bg-bg-secondary disabled:opacity-50 flex items-center gap-1.5"
            >
              <ShieldCheck className="w-3 h-3" />
              {t('verify_report')}
            </button>
          </div>
        )}
      </div>

      {/* Options step: free-form instructions before generation */}
      {optionsTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md m-4 bg-bg-primary border border-border-default rounded shadow-lg">
            <div className="flex items-center justify-between px-4 py-2 border-b border-border-default">
              <span className="text-sm font-semibold text-text-primary truncate">
                {targetLabel(optionsTarget)}
              </span>
              <button
                onClick={() => setOptionsTarget(null)}
                className="text-text-tertiary hover:text-text-primary"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4">
              <label className="block text-xs font-medium text-text-primary mb-1">
                {t('report_length')}
              </label>
              <div className="flex gap-1 mb-3" role="radiogroup">
                {REPORT_LENGTHS.map((level) => (
                  <button
                    key={level}
                    role="radio"
                    aria-checked={reportLength === level}
                    onClick={() => useNeuroneStore.getState().setReportLength(level)}
                    className={`flex-1 px-2 py-1 text-xs rounded border ${reportLength === level
                      ? 'border-border-strong bg-bg-tertiary text-text-primary font-medium'
                      : 'border-border-default text-text-secondary hover:bg-bg-secondary'}`}
                  >
                    {t(`response_length_${level}`)}
                  </button>
                ))}
              </div>
              <label className="block text-xs font-medium text-text-primary mb-1">
                {t('report_instructions_label')}
              </label>
              <textarea
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                rows={4}
                autoFocus
                placeholder={t('report_instructions_placeholder')}
                className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent resize-y"
              />
              <p className="text-xs text-text-tertiary mt-1">
                {t('report_instructions_hint')}
              </p>
            </div>
            <div className="flex justify-end gap-2 px-4 py-2 border-t border-border-default">
              <button
                onClick={() => setOptionsTarget(null)}
                className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
              >
                {t('cancel')}
              </button>
              <button
                onClick={handleConfirmOptions}
                className="px-3 py-1.5 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90"
              >
                {t('generate')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showTemplateManager && (
        <ReportTemplateManager onClose={() => setShowTemplateManager(false)} />
      )}

      {showGenerationPreview && (
        <ReportGenerationPreview
          onClose={() => {
            stopGeneration();
            setShowGenerationPreview(false);
            useNeuroneStore.getState().clearReportGeneration();
          }}
        />
      )}

      {contextPreviewData && (
        <ContextPreview
          {...(contextPreviewData.material !== null
            ? { rawData: contextPreviewData.material.text, tokenTotal: contextPreviewData.material.tokenTotal, requests: contextPreviewData.material.requests }
            : { context: contextPreviewData.context })}
          onConfirm={() => {
            const { target, instructions: instr } = contextPreviewData;
            setContextPreviewData(null);
            startGeneration(target, instr);
          }}
          onCancel={() => setContextPreviewData(null)}
        />
      )}

      {reportVerifying && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="flex items-center gap-3 bg-bg-primary border border-border-default rounded shadow-lg px-6 py-4">
            <Loader2 className="w-4 h-4 text-text-secondary animate-spin" />
            <span className="text-sm text-text-primary">{t('verification_in_progress')}</span>
          </div>
        </div>
      )}

      {reportVerificationWarnings && (
        <ReportVerificationPanel
          warnings={reportVerificationWarnings}
          onDismiss={() => useNeuroneStore.getState().setReportVerificationWarnings(null)}
        />
      )}
    </>
  );
}
