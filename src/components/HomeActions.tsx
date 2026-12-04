import { useState, useEffect } from 'react';
import { Brain, GitCompareArrows } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { getHostAPI } from '../hostAPI.ts';
import { CROSS_ANALYSIS_ENABLED, providerLabel } from '../edition.ts';

interface HomeActionsProps {
  context: 'landing' | 'investigations' | 'dossiers';
}

/**
 * Toolbar buttons for ZN's home page, registered in `home:actions` slot.
 * ZN 2.15.4+ passes { context } prop to distinguish landing vs investigations list.
 *
 * - Landing: hidden (only home:card is shown)
 * - Investigations: "Neurone" config button + "Analyse croisee" (mode one, 2+ investigations)
 */
export function HomeActions({ context }: HomeActionsProps) {
  const mode = useNeuroneStore((s) => s.mode);
  const setShowSynapseConfig = useNeuroneStore((s) => s.setShowSynapseConfig);
  const setCrossAnalysisOpen = useNeuroneStore((s) => s.setCrossAnalysisOpen);
  const globalConfig = useNeuroneStore((s) => s.globalSynapseConfig);
  const { t } = useTranslation('neurone');
  const [dossierCount, setDossierCount] = useState(0);

  useEffect(() => {
    // The count only decides whether to offer the analysis across dossiers
    if (context === 'landing' || !CROSS_ANALYSIS_ENABLED) return;
    getHostAPI().repositories.dossierRepository.getAll()
      .then((invs: any[]) => setDossierCount(invs.length));
  }, [context]);

  // Landing page → hide, only home:card is shown there
  if (context === 'landing') return null;

  const configLabel = globalConfig
    ? `Neurone · ${providerLabel() ?? globalConfig.provider}`
    : 'Neurone';

  return (
    <>
      <button
        onClick={() => setShowSynapseConfig(true)}
        className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
        title={t('global_ai_config')}
      >
        <Brain size={14} />
        {configLabel}
      </button>
      {CROSS_ANALYSIS_ENABLED && mode === 'one' && dossierCount >= 2 && (
        <button
          onClick={() => setCrossAnalysisOpen(true)}
          className="inline-flex items-center gap-1.5 text-xs text-text-tertiary hover:text-text-secondary transition-colors"
          title={t('cross_analysis_desc')}
        >
          <GitCompareArrows size={14} />
          {t('cross_analysis')}
        </button>
      )}
    </>
  );
}
