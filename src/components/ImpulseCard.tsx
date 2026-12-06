// ─── Impulse Card ──────────────────────────────────────────
//
// Single impulse card showing type, source, message, and actions.

import { useCallback } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { Zap, Search, AlertCircle, Clock, Lightbulb, X, MessageSquare } from 'lucide-react';
import { getHostAPI } from '../hostAPI.ts';
import { DOSSIER_LAKE_ID } from '../services/graphTools/lakeTools.ts';
import type { Impulse, ImpulseType } from '../types/neurone.ts';

const TYPE_ICONS: Record<ImpulseType, typeof Zap> = {
  pattern: Zap,
  gap: Search,
  anomaly: AlertCircle,
  temporal: Clock,
  suggestion: Lightbulb,
};

const TYPE_COLORS: Record<ImpulseType, string> = {
  pattern: 'text-accent',
  gap: 'text-warning',
  anomaly: 'text-error',
  temporal: 'text-text-secondary',
  suggestion: 'text-success',
};

interface ImpulseCardProps {
  impulse: Impulse;
  onDismiss: (id: string) => void;
  onAsk: (impulse: Impulse) => void;
}

export function ImpulseCard({ impulse, onDismiss, onAsk }: ImpulseCardProps) {
  const { t } = useTranslation('neurone');
  const Icon = TYPE_ICONS[impulse.type];
  const color = TYPE_COLORS[impulse.type];

  const navigateToElement = useCallback((label: string) => {
    // A DataLake row: shown in its DataLake's views
    const row = impulse.lakeRows?.find((r) => r.label === label);
    if (row) {
      void getHostAPI().datalake?.show?.(impulse.dossierId, { element: row.row, referential: row.lake === DOSSIER_LAKE_ID ? null : row.lake })
        .catch((e: unknown) => console.warn('[OneNeurone] datalake.show', e));
      return;
    }
    try {
      const { useSelectionStore, useViewStore, useDossierStore } = getHostAPI().stores;
      const elements = useDossierStore.getState().elements;
      const el = elements.find((e: any) => e.label === label);
      if (!el) return;

      const { selectElement, clearSelection } = useSelectionStore.getState();
      const { requestViewportChange, setDisplayMode, displayMode } = useViewStore.getState();

      if (displayMode !== 'canvas') setDisplayMode('canvas');
      clearSelection();
      selectElement(el.id);

      const pos = el.position;
      if (pos) {
        const zoom = 1.0;
        const canvasWidth = window.innerWidth - 350;
        const canvasHeight = window.innerHeight;
        setTimeout(() => {
          requestViewportChange({
            x: -pos.x * zoom + canvasWidth / 2,
            y: -pos.y * zoom + canvasHeight / 2,
            zoom,
          });
        }, 50);
      }
    } catch { /* ignore */ }
  }, []);

  return (
    <div
      className={`border border-border-default rounded p-2.5 ${
        impulse.dismissed ? 'opacity-40' : ''
      }`}
    >
      {/* Header */}
      <div className="flex items-start gap-2">
        <Icon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${color}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className={`text-[10px] font-semibold uppercase ${color}`}>
              {t('impulse_' + impulse.type)}
            </span>
            <span className="text-[10px] text-text-tertiary">
              {impulse.source === 'algorithmic' ? t('impulse_source_graph') : t('impulse_source_ai')}
            </span>
          </div>
          <p className="text-sm font-semibold text-text-primary leading-snug">
            {impulse.title}
          </p>
          <p className="text-xs text-text-secondary leading-relaxed mt-0.5">
            {impulse.message}
          </p>

          {/* Element labels (clickable → navigate to element on canvas) */}
          {impulse.elementLabels && impulse.elementLabels.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {impulse.elementLabels.map((label, i) => (
                <button
                  key={`${i}-${label}`}
                  onClick={() => navigateToElement(label)}
                  className="text-[10px] px-1.5 py-0.5 bg-bg-tertiary text-text-secondary rounded hover:bg-accent/10 hover:text-accent cursor-pointer transition-colors"
                  title={t('navigate_to_element')}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Actions */}
        {!impulse.dismissed && (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              onClick={() => onAsk(impulse)}
              className="p-1 text-text-tertiary hover:text-text-primary"
              title={t('ask_about_this')}
            >
              <MessageSquare className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => onDismiss(impulse.id)}
              className="p-1 text-text-tertiary hover:text-text-primary"
              title={t('mark_as_read')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
