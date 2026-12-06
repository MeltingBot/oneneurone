import { useMemo } from 'react';
import { X, Shield } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { estimateTokens } from '../services/contextBuilderService.ts';
import { isRemoteEndpoint } from '../services/endpointLocality.ts';
import { buildSanitizeMap, sanitizeGraphContext, sanitizeText } from '../services/sanitizationService.ts';
import type { GraphContext, SanitizeMap } from '../types/neurone.ts';
import { providerLabel } from '../edition.ts';

interface ContextPreviewProps {
  context?: GraphContext;
  /** Raw text preview (for extraction — shows actual payload) */
  rawData?: string;
  /** Pre-built map to sanitize `rawData` with, instead of deriving one from `context` alone.
   *  Used by extraction, whose map is also extended with PII found in the document itself —
   *  building a fresh graph-only map here would show a preview that doesn't match what's sent. */
  sanitizeMapOverride?: SanitizeMap | null;
  /** Extra note shown next to the sanitization badge (e.g. local NER unavailable — names in this document weren't scanned). */
  sanitizationWarning?: string;
  /** Tokens actually sent, when `rawData` is only an excerpt (first batches) */
  tokenTotal?: number;
  /** Requests the task will send, when more than one */
  requests?: number;
  /** Shown whatever the pseudonymization (e.g. the DataLake's rows go as they are) */
  notice?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ContextPreview({
  context,
  rawData,
  sanitizeMapOverride,
  sanitizationWarning,
  tokenTotal,
  requests,
  notice,
  onConfirm,
  onCancel,
}: ContextPreviewProps) {
  const { t } = useTranslation('neurone');
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const sanitizationEnabled = useNeuroneStore((s) => s.sanitizationEnabled);
  const sanitizationMode = useNeuroneStore((s) => s.sanitizationMode);
  const isCloud = synapseConfig ? isRemoteEndpoint(synapseConfig) : false;
  const shouldSanitize = isCloud && sanitizationEnabled;

  // Apply sanitization for display so the user sees exactly what the LLM receives
  const { displayText, tokenEstimate } = useMemo(() => {
    if (shouldSanitize && (context || sanitizeMapOverride)) {
      const map = sanitizeMapOverride ?? buildSanitizeMap(context!, sanitizationMode);
      const sanitizedCtx = context ? sanitizeGraphContext(context, map) : undefined;
      const sanitizedRaw = rawData ? sanitizeText(rawData, map) : undefined;
      const text = sanitizedRaw ?? JSON.stringify(sanitizedCtx, null, 2);
      const tokens = sanitizedRaw
        ? estimateTokens(sanitizedRaw)
        : sanitizedCtx?.tokenEstimate ?? 0;
      return { displayText: text, tokenEstimate: tokens };
    }

    const text = rawData ?? JSON.stringify(context, null, 2);
    const tokens = rawData
      ? estimateTokens(rawData)
      : context?.tokenEstimate ?? 0;
    return { displayText: text, tokenEstimate: tokens };
  }, [context, rawData, shouldSanitize, sanitizationMode, sanitizeMapOverride]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-2xl max-h-[80vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-border-default">
          <div>
            <h2 className="text-sm font-semibold text-text-primary">
              {t('context_preview_title')}
            </h2>
            <p className="text-xs text-text-secondary mt-1">
              {t('destination')} : {providerLabel() ?? synapseConfig?.provider} ({synapseConfig?.endpoint})
            </p>
          </div>
          <button
            onClick={onCancel}
            className="text-text-tertiary hover:text-text-primary"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Stats */}
        <div className="px-4 py-2 border-b border-border-default flex gap-4 text-xs text-text-secondary">
          {context && (
            <>
              <span>{t('elements')}: {context.elements.length}</span>
              <span>{t('links')}: {context.links.length}</span>
            </>
          )}
          <span>~{(tokenTotal ?? tokenEstimate).toLocaleString()} tokens</span>
          {requests != null && requests > 1 && <span>{t('adv_requests', { count: requests })}</span>}
          {shouldSanitize && (
            <span className="flex items-center gap-1 text-success">
              <Shield className="w-3 h-3" />
              {t('sanitization_active')}
            </span>
          )}
        </div>

        {shouldSanitize && sanitizationWarning && (
          <div className="px-4 py-2 border-b border-border-default text-xs text-warning">
            {sanitizationWarning}
          </div>
        )}

        {notice && (
          <div className="px-4 py-2 border-b border-border-default text-xs text-warning" data-testid="context-preview-notice">
            {notice}
          </div>
        )}

        {/* Content preview */}
        <div className="flex-1 overflow-y-auto p-4">
          <pre className="text-xs font-mono bg-bg-tertiary border border-border-default rounded p-3 text-text-primary whitespace-pre-wrap break-words">
            {displayText}
          </pre>
        </div>

        {/* Actions */}
        <div className="flex gap-2 p-4 border-t border-border-default">
          <button
            onClick={onCancel}
            className="flex-1 px-4 py-2 text-sm border border-border-default rounded hover:bg-bg-secondary text-text-primary"
          >
            {t('cancel')}
          </button>
          <button
            onClick={onConfirm}
            className="flex-1 px-4 py-2 text-sm font-medium text-white bg-accent rounded hover:bg-accent/90"
          >
            {t('send')}
          </button>
        </div>
      </div>
    </div>
  );
}
