import { useMemo } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { useNeurone } from '../hooks/useNeurone.ts';
import { DialogueChat } from './DialogueChat.tsx';
import { ImpulseList } from './ImpulseList.tsx';
import { ExtractionPanel } from './ExtractionPanel.tsx';
import type { PanelPluginProps } from 'zeroneurone-app/src/types/plugins.ts';
import type { CortexTab } from '../types/neurone.ts';

export function CortexPanel({ dossierId }: PanelPluginProps) {
  useNeurone(dossierId);
  const mode = useNeuroneStore((s) => s.mode);
  const cortexTab = useNeuroneStore((s) => s.cortexTab);
  const setCortexTab = useNeuroneStore((s) => s.setCortexTab);
  const { t } = useTranslation('neurone');

  const TABS = useMemo(() => {
    const tabs: { id: CortexTab; label: string }[] = [
      { id: 'dialogue', label: t('dialogue') },
      { id: 'impulses', label: t('impulses') },
      { id: 'extraction', label: t('extraction') },
    ];
    return tabs;
  }, [t]);

  if (mode === 'zero') return null;

  return (
    <div className="flex flex-col h-full">
      {/* Tab bar */}
      <div className="flex items-center border-b border-border-default px-2">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setCortexTab(tab.id)}
            className={`px-3 py-2 text-sm font-medium border-b-2 ${
              cortexTab === tab.id
                ? 'text-text-primary border-accent'
                : 'text-text-secondary border-transparent hover:text-text-primary'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content — kept mounted via display:none to preserve analysis state */}
      <div className="flex-1 overflow-hidden relative">
        <div className={`absolute inset-0 ${cortexTab === 'dialogue' ? '' : 'hidden'}`}>
          <DialogueChat dossierId={dossierId} />
        </div>
        <div className={`absolute inset-0 ${cortexTab === 'impulses' ? '' : 'hidden'}`}>
          <ImpulseList dossierId={dossierId} />
        </div>
        <div className={`absolute inset-0 ${cortexTab === 'extraction' ? '' : 'hidden'}`}>
          <ExtractionPanel dossierId={dossierId} />
        </div>
      </div>
    </div>
  );
}
