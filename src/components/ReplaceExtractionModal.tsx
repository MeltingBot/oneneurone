import { useEffect } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';

/**
 * A new extraction was asked (MarkNeurone's reader, context menu) while
 * entities of the current results are still pending: replace them or not.
 */
export function ReplaceExtractionModal() {
  const pendingSource = useNeuroneStore((s) => s.pendingExtractionSource);
  const pendingCount = useNeuroneStore((s) => s.extractionResults?.filter((e) => e.status === 'pending').length ?? 0);
  const confirm = useNeuroneStore((s) => s.confirmExtractionSource);
  const cancel = useNeuroneStore((s) => s.cancelExtractionSource);
  const { t } = useTranslation('neurone');

  useEffect(() => {
    if (!pendingSource) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pendingSource, cancel]);

  if (!pendingSource) return null;
  const label = pendingSource.texts.map((tx) => tx.reference || tx.elementLabel).join(', ');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={cancel}>
      <div
        className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-md flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-border-default">
          <h2 className="text-sm font-semibold">{t('replace_extraction_title')}</h2>
          <button onClick={cancel} className="text-text-tertiary hover:text-text-secondary" aria-label={t('cancel')}>
            <X size={16} />
          </button>
        </div>
        <div className="p-4 space-y-2">
          <p className="text-sm text-text-primary">{t('replace_extraction_body', { count: pendingCount })}</p>
          {label && <p className="text-xs text-text-secondary truncate" title={label}>{t('replace_extraction_new', { label })}</p>}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t border-border-default bg-bg-secondary">
          <button
            onClick={cancel}
            className="border border-border-default text-text-primary bg-bg-primary hover:bg-bg-secondary px-3 py-1.5 text-sm font-medium rounded"
          >
            {t('cancel')}
          </button>
          <button
            onClick={confirm}
            autoFocus
            className="bg-accent text-white hover:bg-accent-hover px-3 py-1.5 text-sm font-medium rounded"
          >
            {t('replace_extraction_confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
