import { Brain, Loader2 } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { SynapseStatus } from './SynapseStatus.tsx';

function GLiNERIndicator() {
  const { t } = useTranslation('neurone');
  const glinerConfig = useNeuroneStore((s) => s.glinerConfig);
  const glinerStatus = useNeuroneStore((s) => s.glinerStatus);
  const glinerProgress = useNeuroneStore((s) => s.glinerProgress);

  if (!glinerConfig.enabled) return null;

  if (glinerStatus === 'loading') {
    return (
      <span className="flex items-center gap-1 text-xs text-text-tertiary" title={t('gliner_loading')}>
        <Loader2 className="w-3 h-3 animate-spin" />
        <span>NER{glinerProgress > 0 ? ` ${glinerProgress}%` : ''}</span>
      </span>
    );
  }

  if (glinerStatus === 'ready') {
    return (
      <span className="text-xs text-success" title={t('gliner_ready')}>
        {'\u25CF'} NER
      </span>
    );
  }

  if (glinerStatus === 'error') {
    return (
      <span className="text-xs text-error" title={t('gliner_error')}>
        {'\u25CB'} NER
      </span>
    );
  }

  // idle but enabled — not loaded yet
  return (
    <span className="text-xs text-text-tertiary" title={t('gliner_title')}>
      {'\u25CB'} NER
    </span>
  );
}

export function CortexToggle() {
  const mode = useNeuroneStore((s) => s.mode);
  const setShowSynapseConfig = useNeuroneStore((s) => s.setShowSynapseConfig);
  const { t } = useTranslation('neurone');

  if (mode === 'zero') {
    return (
      <button
        onClick={() => setShowSynapseConfig(true)}
        className="flex items-center gap-1.5 px-2 py-1 text-xs text-text-tertiary hover:text-text-secondary"
        title={t('neurone')}
      >
        <Brain className="w-4 h-4" />
        <span>{t('neurone')}</span>
      </button>
    );
  }

  return (
    <button
      onClick={() => setShowSynapseConfig(true)}
      className="flex items-center gap-1.5 px-2 py-1 text-xs border rounded text-text-primary border-accent/50 bg-accent/5"
      title={t('neurone')}
    >
      <Brain className="w-4 h-4" />
      <span>{t('neurone')}</span>
      <span className="text-text-tertiary">&middot;</span>
      <SynapseStatus />
      <GLiNERIndicator />
    </button>
  );
}
