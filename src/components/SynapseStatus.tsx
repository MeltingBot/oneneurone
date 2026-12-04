import { useEffect, useRef } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { testConnection } from '../services/synapseService.ts';
import { requestBlockedReason } from '../services/requestGate.ts';
import { providerLabel } from '../edition.ts';

export function SynapseStatus() {
  const { t } = useTranslation('neurone');
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const synapseStatus = useNeuroneStore((s) => s.synapseStatus);
  const setSynapseStatus = useNeuroneStore((s) => s.setSynapseStatus);
  const tested = useRef(false);

  // Auto-test connection on mount when config exists but status is disconnected
  // Skip for transformersjs — model loading is too heavy for auto-test
  useEffect(() => {
    if (!synapseConfig || synapseStatus !== 'disconnected' || tested.current) return;
    if (synapseConfig.provider === 'transformersjs') return;
    // Host suspends writes: nothing is sent, the test waits for the next mount
    if (requestBlockedReason()) return;
    tested.current = true;
    void testConnection(synapseConfig).then((ok) => {
      if (ok) setSynapseStatus('connected');
    });
  }, [synapseConfig, synapseStatus, setSynapseStatus]);

  if (!synapseConfig) return null;

  // Show model name (short) or provider label
  const model = synapseConfig.model;
  const shortModel = model.length > 20 ? model.slice(0, 20) + '\u2026' : model;
  const label = shortModel || providerLabel() || t('provider_' + synapseConfig.provider);

  return (
    <span className="text-xs text-text-secondary">
      {synapseStatus === 'connected' ? '\u25CF' : '\u25CB'} {label}
    </span>
  );
}
