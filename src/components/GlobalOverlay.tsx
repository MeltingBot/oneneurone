import { SynapseConfig } from './SynapseConfig.tsx';
import { CrossAnalysisModal } from './CrossAnalysisModal.tsx';
import { AboutModal } from './AboutModal.tsx';
import { PrivacyModal } from './PrivacyModal.tsx';
import { ReplaceExtractionModal } from './ReplaceExtractionModal.tsx';
import { CROSS_ANALYSIS_ENABLED } from '../edition.ts';

/**
 * Invisible component registered in `app:global` slot (ZN 2.15.4+).
 * Always mounted at app root — hosts all modals in a single place.
 * No more duplication across header:right and home:banner.
 */
export function GlobalOverlay() {
  return (
    <>
      <SynapseConfig />
      {CROSS_ANALYSIS_ENABLED ? <CrossAnalysisModal /> : null}
      <AboutModal />
      <PrivacyModal />
      <ReplaceExtractionModal />
    </>
  );
}
