import { useTranslation } from '../hooks/useTranslation.ts';
import { Check, X, GitMerge, AlertTriangle, MapPin, Calendar, Undo2 } from 'lucide-react';
import type { ExtractedEntity } from '../types/neurone.ts';

interface ExtractionRowProps {
  entity: ExtractedEntity;
  existingLabel?: string;
  onAccept: () => void;
  onReject: () => void;
  onMerge: () => void;
  onRestore: () => void;
}

export function ExtractionRow({
  entity,
  existingLabel,
  onAccept,
  onReject,
  onMerge,
  onRestore,
}: ExtractionRowProps) {
  const { t } = useTranslation('neurone');
  const isDuplicate = entity.matchedElementId != null;
  const isHandled = entity.status !== 'pending';

  return (
    <div
      className={`flex items-start gap-2 px-3 py-2 border-b border-border-default text-sm ${
        isHandled ? 'opacity-50' : ''
      }`}
    >
      {/* Type badge */}
      <span className="shrink-0 mt-0.5 px-1.5 py-0.5 text-xs font-medium bg-bg-tertiary border border-border-default rounded text-text-secondary">
        {t('type_' + entity.type) || entity.type}
      </span>

      {/* Name + context + properties + date + geo + duplicate warning */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-text-primary truncate">
            {entity.name}
          </span>
          <span className="text-xs text-text-tertiary shrink-0">
            {entity.confidence}%
          </span>
        </div>

        {entity.context && (
          <p className="text-xs text-text-tertiary mt-0.5 truncate">
            {entity.context}
          </p>
        )}

        {/* Properties */}
        {entity.properties && entity.properties.length > 0 && (
          <div className="flex flex-wrap gap-x-2 gap-y-0.5 mt-1">
            {entity.properties.map((p, i) => (
              <span key={i} className="text-xs text-text-secondary">
                <span className="text-text-tertiary">{p.key}:</span> {p.value}
              </span>
            ))}
          </div>
        )}

        {/* Date + Geo */}
        {(entity.date || entity.geo) && (
          <div className="flex items-center gap-2 mt-1">
            {entity.date && (
              <span className="flex items-center gap-0.5 text-xs text-text-tertiary">
                <Calendar className="w-3 h-3" />
                {entity.date}
              </span>
            )}
            {entity.geo && (
              <span className="flex items-center gap-0.5 text-xs text-text-tertiary">
                <MapPin className="w-3 h-3" />
                {entity.geo.lat.toFixed(3)}, {entity.geo.lng.toFixed(3)}
              </span>
            )}
          </div>
        )}

        {isDuplicate && !isHandled && existingLabel && (
          <div className="flex items-center gap-1 mt-1 text-xs text-warning">
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span className="truncate">
              {t('similar_to')} &laquo;{existingLabel}&raquo; ({Math.round((entity.matchSimilarity ?? 0) * 100)}%)
            </span>
          </div>
        )}

        {!isDuplicate && !isHandled && entity.suggestedMatch && (
          <div className="flex items-center gap-1 mt-1 text-xs text-accent">
            <GitMerge className="w-3 h-3 shrink-0" />
            <span className="truncate">
              LLM: {t('similar_to')} &laquo;{entity.suggestedMatch}&raquo;
            </span>
          </div>
        )}

        {isHandled && (
          <span className={`text-xs mt-0.5 inline-block ${
            entity.status === 'accepted' ? 'text-success' :
            entity.status === 'merged' ? 'text-accent' :
            'text-text-tertiary'
          }`}>
            {entity.status === 'accepted' ? t('accepted') :
             entity.status === 'merged' ? t('merged') :
             t('rejected')}
          </span>
        )}
      </div>

      {/* Actions */}
      {!isHandled ? (
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={onMerge}
            className={`p-1 hover:text-accent ${isDuplicate ? 'text-warning' : 'text-text-tertiary'}`}
            title={t('merge')}
          >
            <GitMerge className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onAccept}
            className="p-1 text-text-tertiary hover:text-success"
            title={t('accept')}
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onReject}
            className="p-1 text-text-tertiary hover:text-error"
            title={t('reject')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : entity.status === 'rejected' && (
        <button
          onClick={onRestore}
          className="p-1 text-text-tertiary hover:text-text-primary shrink-0"
          title={t('restore')}
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}
