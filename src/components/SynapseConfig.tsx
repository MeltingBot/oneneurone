import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { X, Check, AlertCircle, Loader2, RefreshCw, Trash2, Shield, ChevronDown } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import {
  testConnection,
  fetchModels,
  getDefaultOllamaConfig,
  getDefaultConfig,
  getStaticModels,
  isCloudProvider,
  guessContextFormat,
  hasWebGPU,
  isSmallBrowserModel,
  getModelCapabilities,
  supportsReasoningEffort,
} from '../services/synapseService.ts';
import { transformersAdapter } from '../services/transformersAdapter.ts';
import { initGLiNER, terminateGLiNER } from '../services/glinerService.ts';
import { loadProviderConfig, saveProviderConfig, purgeAllData } from '../db/neuroneDb.ts';
import { isCryptoAvailable } from '../services/cryptoService.ts';
import { TagMappingPanel } from './TagMappingPanel.tsx';
import type { SynapseConfig as SynapseConfigType } from '../types/neurone.ts';
import type { SynapseProvider, ReasoningEffort } from '../types/neurone.ts';
import { PROVIDERS_LOCKED, getLockedProvider, getLockedProviderError } from '../edition.ts';
import { isRemoteEndpoint, deducedEndpointScope, canDeclareLocal, isLoopbackEndpoint } from '../services/endpointLocality.ts';

type ConfigTab = 'llm' | 'privacy' | 'tags';

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function formatTokens(tokens: number): string {
  if (tokens >= 1024) return `${Math.round(tokens / 1024)}K`;
  return String(tokens);
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SynapseConfig() {
  const { t } = useTranslation('neurone');
  const showSynapseConfig = useNeuroneStore((s) => s.showSynapseConfig);
  const setShowSynapseConfig = useNeuroneStore((s) => s.setShowSynapseConfig);
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const setGlobalSynapseConfig = useNeuroneStore((s) => s.setGlobalSynapseConfig);
  const setSynapseStatus = useNeuroneStore((s) => s.setSynapseStatus);
  const mode = useNeuroneStore((s) => s.mode);
  const setMode = useNeuroneStore((s) => s.setMode);
  const cloudPreviewEnabled = useNeuroneStore((s) => s.cloudPreviewEnabled);
  const setCloudPreviewEnabled = useNeuroneStore((s) => s.setCloudPreviewEnabled);
  const toolLogVisible = useNeuroneStore((s) => s.toolLogVisible);
  const setToolLogVisible = useNeuroneStore((s) => s.setToolLogVisible);
  const clearToolLogs = useNeuroneStore((s) => s.clearToolLogs);
  const resetToDefaults = useNeuroneStore((s) => s.resetToDefaults);
  const sanitizationEnabled = useNeuroneStore((s) => s.sanitizationEnabled);
  const setSanitizationEnabled = useNeuroneStore((s) => s.setSanitizationEnabled);
  const sanitizationMode = useNeuroneStore((s) => s.sanitizationMode);
  const setSanitizationMode = useNeuroneStore((s) => s.setSanitizationMode);
  const transformersStatus = useNeuroneStore((s) => s.transformersStatus);
  const transformersProgress = useNeuroneStore((s) => s.transformersProgress);
  const transformersProgressText = useNeuroneStore((s) => s.transformersProgressText);
  const transformersDevice = useNeuroneStore((s) => s.transformersDevice);
  const setTransformersStatus = useNeuroneStore((s) => s.setTransformersStatus);
  const glinerStatus = useNeuroneStore((s) => s.glinerStatus);
  const glinerProgress = useNeuroneStore((s) => s.glinerProgress);
  const glinerConfig = useNeuroneStore((s) => s.glinerConfig);
  const setGLiNERStatus = useNeuroneStore((s) => s.setGLiNERStatus);
  const setGLiNERConfig = useNeuroneStore((s) => s.setGLiNERConfig);

  const [localConfig, setLocalConfig] = useState<SynapseConfigType>(
    synapseConfig ?? getDefaultOllamaConfig(),
  );
  const [localActive, setLocalActive] = useState(mode === 'one');
  const [activeTab, setActiveTab] = useState<ConfigTab>('llm');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<'success' | 'error' | null>(
    null,
  );
  const [testError, setTestError] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>(
    () => getStaticModels((synapseConfig ?? getDefaultOllamaConfig()).provider),
  );
  const [loadingModels, setLoadingModels] = useState(false);
  const [purgeConfirm, setPurgeConfirm] = useState(false);
  const [clearLogConfirm, setClearLogConfirm] = useState(false);
  const [clearedLogs, setClearedLogs] = useState<number | null>(null);
  const [purging, setPurging] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [cacheEntries, setCacheEntries] = useState<{ modelId: string; displayName: string; sizeBytes: number }[]>([]);

  const refreshCachedModels = useCallback(async () => {
    const entries = await transformersAdapter.listCachedModelGroups();
    setCacheEntries(entries);
  }, []);

  // Load cached models list on mount and when provider is transformersjs
  useEffect(() => {
    if (localConfig.provider === 'transformersjs') {
      void refreshCachedModels();
    }
  }, [localConfig.provider, refreshCachedModels]);

  if (!showSynapseConfig) return null;

  const isCloud = isCloudProvider(localConfig.provider);
  // Privacy follows where the data goes, not the provider type
  const isRemote = isRemoteEndpoint(localConfig);
  const lockedScope = PROVIDERS_LOCKED ? getLockedProvider()?.scope : undefined;
  const declaredLocal = !isRemote && localConfig.provider !== 'transformersjs'
    && !isLoopbackEndpoint(localConfig.endpoint);

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setTestError(null);
    try {
      // Ensure WebLLM adapter callbacks are wired before loading
      // (normally done in setGlobalSynapseConfig on save, but test can run before save)
      if (localConfig.provider === 'transformersjs') {
        setGlobalSynapseConfig(localConfig);
      }
      const ok = await testConnection(localConfig);
      setTestResult(ok ? 'success' : 'error');
      // Refresh cache list after a model download
      if (localConfig.provider === 'transformersjs') {
        void refreshCachedModels();
      }
    } catch (err: unknown) {
      setTestResult('error');
      setTestError(err instanceof Error ? err.message : String(err));
    }
    setTesting(false);
  };

  const handleSave = async () => {
    await saveProviderConfig(localConfig);
    setGlobalSynapseConfig(localConfig);
    setSynapseStatus('connected');
    setMode(localActive ? 'one' : 'zero');
    setShowSynapseConfig(false);
  };

  const handleClose = () => {
    setShowSynapseConfig(false);
  };

  const tabs: { key: ConfigTab; label: string }[] = [
    { key: 'llm', label: t('tab_llm') },
    { key: 'privacy', label: t('tab_privacy') },
    { key: 'tags', label: t('tab_tags') },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-bg-primary border border-border-default rounded shadow-lg w-full max-w-lg flex flex-col max-h-[80vh]">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 shrink-0">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-text-primary">
              {t('neurone')}
            </h2>
            <button
              onClick={handleClose}
              className="text-text-tertiary hover:text-text-primary"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Active toggle */}
          <div className="flex items-center justify-between">
            <span className="text-sm text-text-primary">{t('activate_neurone')}</span>
            <button
              onClick={() => setLocalActive(!localActive)}
              style={{ width: 36, height: 20, borderRadius: 10, position: 'relative', flexShrink: 0, backgroundColor: localActive ? 'var(--color-accent, #2563eb)' : '#9ca3af', transition: 'background-color 0.15s' }}
            >
              <span
                style={{ width: 16, height: 16, borderRadius: 8, position: 'absolute', top: 2, left: localActive ? 18 : 2, transition: 'left 0.15s', backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.15)' }}
              />
            </button>
          </div>
        </div>

        {/* Tab bar */}
        <div className="flex border-b border-border-default px-6 shrink-0">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                activeTab === tab.key
                  ? 'border-accent text-accent'
                  : 'border-transparent text-text-tertiary hover:text-text-secondary'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {activeTab === 'llm' && (
            <div className="space-y-4">
              {/* Provider */}
              <div>
                <label className="block text-xs font-medium text-text-secondary mb-1">
                  {t('provider')}
                </label>
                {PROVIDERS_LOCKED ? (
                  getLockedProvider() ? (
                    <p className="px-3 py-2 text-sm border border-border-default rounded bg-bg-secondary text-text-primary">
                      {getLockedProvider()!.label}
                    </p>
                  ) : (
                    <p className="text-xs text-error flex items-center gap-1">
                      <AlertCircle size={12} />
                      {t('locked_config_missing', { detail: getLockedProviderError() ?? '' })}
                    </p>
                  )
                ) : (
                <select
                  value={localConfig.provider}
                  onChange={async (e) => {
                    const provider = e.target.value as SynapseProvider;
                    await saveProviderConfig(localConfig);
                    const saved = await loadProviderConfig(provider);
                    setLocalConfig(saved ?? getDefaultConfig(provider));
                    setAvailableModels(getStaticModels(provider));
                    setTestResult(null);
                  }}
                  className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                >
                  <option value="ollama">{t('provider_ollama')}</option>
                  <option value="lmstudio">{t('provider_lmstudio')}</option>
                  <option value="anthropic">{t('provider_anthropic')}</option>
                  <option value="openai">{t('provider_openai')}</option>
                  <option value="mistral">{t('provider_mistral')}</option>
                  <option value="custom">{t('provider_custom')}</option>
                  <option value="transformersjs">{t('provider_transformersjs')}</option>
                </select>
                )}
              </div>

              {/* Endpoint (hidden for transformersjs — model ID is used directly) */}
              {localConfig.provider !== 'transformersjs' && (
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    {t('endpoint')}
                  </label>
                  <input
                    type="text"
                    value={localConfig.endpoint}
                    readOnly={PROVIDERS_LOCKED}
                    onChange={(e) =>
                      // A qualification made for one address does not carry over to another
                      setLocalConfig({ ...localConfig, endpoint: e.target.value, endpointScope: undefined })
                    }
                    className={`w-full px-3 py-2 text-sm border border-border-default rounded text-text-primary ${PROVIDERS_LOCKED ? 'bg-bg-secondary' : 'bg-bg-primary'}`}
                    placeholder={PROVIDERS_LOCKED ? '' : 'http://localhost:11434/v1/chat/completions'}
                  />
                </div>
              )}

              {/* API key (cloud only) */}
              {isCloud && (
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    {t('api_key')}
                  </label>
                  <input
                    type="password"
                    value={localConfig.apiKey ?? ''}
                    onChange={(e) =>
                      setLocalConfig({ ...localConfig, apiKey: e.target.value })
                    }
                    className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                    placeholder={
                      localConfig.provider === 'anthropic' ? 'sk-ant-...'
                      : localConfig.provider === 'mistral' ? 'xxxxxxxxxxxxxxxx'
                      : 'sk-...'
                    }
                  />
                  {PROVIDERS_LOCKED && getLockedProvider()?.apiKeyUrl && (
                    <a
                      href={getLockedProvider()!.apiKeyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1 inline-block text-xs text-accent hover:underline"
                    >
                      {t('locked_get_key')}
                    </a>
                  )}
                  {localConfig.apiKey && !isCryptoAvailable() && (
                    <p className="mt-1 text-xs text-warning flex items-center gap-1">
                      <AlertCircle size={12} />
                      {t('crypto_unavailable_warning')}
                    </p>
                  )}
                </div>
              )}

              {/* Model */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-text-secondary">
                    {localConfig.provider === 'transformersjs' ? t('model_id_hf') : t('model')}
                  </label>
                  {localConfig.provider !== 'transformersjs' && (
                    <button
                      type="button"
                      onClick={async () => {
                        setLoadingModels(true);
                        setTestError(null);
                        try {
                          const models = await fetchModels(localConfig);
                          setAvailableModels(models);
                        } catch (err: unknown) {
                          setTestResult('error');
                          setTestError(err instanceof Error ? err.message : String(err));
                        }
                        setLoadingModels(false);
                      }}
                      disabled={loadingModels}
                      className="flex items-center gap-1 text-xs text-text-tertiary hover:text-text-primary disabled:opacity-50"
                      title={t('fetch_models')}
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingModels ? 'animate-spin' : ''}`} />
                      <span>{t('fetch')}</span>
                    </button>
                  )}
                </div>
                {availableModels.length > 0 ? (
                  <select
                    value={localConfig.model}
                    onChange={(e) => {
                      const model = e.target.value;
                      const updates: Partial<SynapseConfigType> = {
                        model,
                        contextFormat: guessContextFormat(model),
                      };
                      // For transformersjs, endpoint = model ID
                      if (localConfig.provider === 'transformersjs') {
                        updates.endpoint = model;
                      }
                      setLocalConfig({ ...localConfig, ...updates });
                    }}
                    className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                  >
                    {!availableModels.includes(localConfig.model) && localConfig.model && (
                      <option value={localConfig.model}>{localConfig.model}</option>
                    )}
                    {availableModels.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={localConfig.model}
                    onChange={(e) => {
                      const model = e.target.value;
                      const updates: Partial<SynapseConfigType> = {
                        model,
                        contextFormat: guessContextFormat(model),
                      };
                      if (localConfig.provider === 'transformersjs') {
                        updates.endpoint = model;
                      }
                      setLocalConfig({ ...localConfig, ...updates });
                    }}
                    className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                    placeholder={localConfig.provider === 'transformersjs' ? 'SmolLM2-360M-Instruct-q4f16_1-MLC' : 'llama3.1'}
                  />
                )}
              </div>

              {/* Model capabilities (from /v1/models) */}
              {(() => {
                const caps = getModelCapabilities(localConfig.model);
                if (!caps) return null;
                return (
                  <div className="text-[10px] text-text-tertiary flex gap-3">
                    {caps.contextLength && <span>{t('model_context')}: {(caps.contextLength / 1024).toFixed(0)}K</span>}
                    {caps.maxCompletionTokens && <span>{t('model_max_output')}: {(caps.maxCompletionTokens / 1024).toFixed(0)}K</span>}
                  </div>
                );
              })()}

              {/* Small model quality warning */}
              {localConfig.provider === 'transformersjs' && isSmallBrowserModel(localConfig.model) && (
                <div className="flex items-start gap-2 p-2 border border-warning/30 rounded bg-warning/5">
                  <AlertCircle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
                  <span className="text-xs text-warning">{t('small_model_warning')}</span>
                </div>
              )}

              {/* Transformers.js status (progress bar + device + note) */}
              {localConfig.provider === 'transformersjs' && (
                <div className="space-y-2">
                  {/* WebGPU required warning */}
                  {!hasWebGPU() && (
                    <div className="flex items-start gap-2 p-2 border border-warning/30 rounded bg-warning/5">
                      <AlertCircle className="w-3.5 h-3.5 text-warning shrink-0 mt-0.5" />
                      <span className="text-xs text-warning">{t('webgpu_required')}</span>
                    </div>
                  )}

                  {/* Device indicator */}
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-text-secondary">{t('transformers_device')}</span>
                    <span className="text-text-primary font-medium">
                      {transformersDevice
                        ? transformersDevice.toUpperCase()
                        : hasWebGPU() ? 'WebGPU' : t('transformers_device_unknown')}
                    </span>
                  </div>

                  {/* Progress bar (visible during loading) */}
                  {transformersStatus === 'loading' && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-text-secondary">{t('transformers_loading')}</span>
                        <span className="text-text-tertiary">{Math.round(transformersProgress)}%</span>
                      </div>
                      <div className="w-full h-1.5 bg-bg-tertiary rounded overflow-hidden">
                        <div
                          className="h-full bg-accent rounded transition-[width] duration-200"
                          style={{ width: `${transformersProgress}%` }}
                        />
                      </div>
                      {transformersProgressText && (
                        <p className="text-xs text-text-tertiary truncate">
                          {transformersProgressText}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Ready indicator */}
                  {transformersStatus === 'ready' && (
                    <div className="flex items-center gap-1.5 text-xs text-success">
                      <Check className="w-3 h-3" />
                      <span>{t('transformers_ready')}</span>
                    </div>
                  )}

                  {/* Cached models list */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-text-secondary">{t('cached_models')}</span>
                      <button
                        type="button"
                        onClick={() => void refreshCachedModels()}
                        className="text-xs text-text-tertiary hover:text-text-primary"
                      >
                        <RefreshCw className="w-3 h-3" />
                      </button>
                    </div>
                    {cacheEntries.length === 0 ? (
                      <p className="text-xs text-text-tertiary">{t('no_cached_models')}</p>
                    ) : (
                      <>
                        {cacheEntries.map((entry) => (
                          <div key={entry.modelId} className="flex items-center justify-between gap-2 py-0.5">
                            <span className="text-xs text-text-primary truncate flex-1" title={entry.modelId}>
                              {entry.displayName}
                            </span>
                            <span className="text-xs text-text-tertiary shrink-0">
                              {formatBytes(entry.sizeBytes)}
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                setDeleting(entry.modelId);
                                await transformersAdapter.deleteModelFromAllCaches(entry.modelId);
                                if (transformersAdapter.getLoadedModelId() === null) {
                                  setTransformersStatus('idle');
                                  setSynapseStatus('disconnected');
                                }
                                await refreshCachedModels();
                                setDeleting(null);
                              }}
                              disabled={deleting !== null}
                              className="shrink-0 flex items-center gap-1 text-xs text-text-tertiary hover:text-error disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              {deleting === entry.modelId && <Loader2 className="w-3 h-3 animate-spin" />}
                            </button>
                          </div>
                        ))}
                        <div className="text-xs text-text-tertiary pt-0.5">
                          {t('total')}: {formatBytes(cacheEntries.reduce((s, e) => s + e.sizeBytes, 0))}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Local privacy note */}
                  <p className="text-xs text-text-tertiary">
                    {t('transformers_local_note')}
                  </p>
                </div>
              )}

              {/* Test connection / Load model */}
              <button
                onClick={handleTest}
                disabled={testing || transformersStatus === 'loading' || (localConfig.provider === 'transformersjs' && !hasWebGPU())}
                className="w-full px-4 py-2 text-sm font-medium border border-border-default rounded hover:bg-bg-secondary disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {(testing || (localConfig.provider === 'transformersjs' && transformersStatus === 'loading')) && (
                  <Loader2 className="w-3 h-3 animate-spin" />
                )}
                {localConfig.provider === 'transformersjs'
                  ? (transformersStatus === 'loading' ? t('loading_model') : t('load_model'))
                  : (testing ? t('testing') : t('test_connection'))}
              </button>

              {/* Test result */}
              {testResult && (
                <div
                  className={`flex items-center gap-2 text-sm ${
                    testResult === 'success' ? 'text-success' : 'text-error'
                  }`}
                >
                  {testResult === 'success' ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>{t('connection_success')}</span>
                    </>
                  ) : (
                    <>
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{testError ?? t('connection_failed')}</span>
                    </>
                  )}
                </div>
              )}

              {/* Thinking effort (Anthropic, OpenAI) — applies to every Neurone request */}
              {(localConfig.provider === 'anthropic' || localConfig.provider === 'openai') && (
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    {t('reasoning_effort')}
                  </label>
                  <select
                    value={localConfig.reasoningEffort ?? ''}
                    onChange={(e) =>
                      setLocalConfig({
                        ...localConfig,
                        reasoningEffort: (e.target.value || undefined) as ReasoningEffort | undefined,
                      })
                    }
                    className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                  >
                    <option value="">{t('effort_default')}</option>
                    <option value="low">{t('effort_low')}</option>
                    <option value="medium">{t('effort_medium')}</option>
                    <option value="high">{t('effort_high')}</option>
                  </select>
                  <p className="text-xs text-text-tertiary mt-1">
                    {localConfig.model && !supportsReasoningEffort(localConfig)
                      ? t('effort_unsupported')
                      : t('effort_hint')}
                  </p>
                </div>
              )}

              {/* Advanced accordion */}
              <details className="border-t border-border-default pt-3 mt-3">
                <summary className="flex items-center gap-1 cursor-pointer text-xs font-medium text-text-secondary hover:text-text-primary select-none">
                  <ChevronDown className="w-3 h-3 transition-transform [[open]>&]:rotate-180" />
                  {t('advanced')}
                </summary>
                <div className="space-y-4 pt-3">

                  {/* Context format */}
                  <div>
                    <label className="block text-xs font-medium text-text-secondary mb-1">
                      {t('context_format')}
                    </label>
                    <select
                      value={localConfig.contextFormat}
                      onChange={(e) =>
                        setLocalConfig({
                          ...localConfig,
                          contextFormat: e.target.value as 'text' | 'json' | 'browser',
                        })
                      }
                      className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                    >
                      <option value="text">{t('format_text')}</option>
                      <option value="json">{t('format_json')}</option>
                      <option value="browser">{t('format_browser')}</option>
                    </select>
                    <p className="text-xs text-text-tertiary mt-1">
                      {t('format_hint')}
                    </p>
                  </div>

                  {/* Max tokens slider for local providers */}
                  {(localConfig.provider === 'ollama' || localConfig.provider === 'lmstudio') && (
                    <div>
                      <label className="block text-xs font-medium text-text-secondary mb-1">
                        {t('max_tokens_local')} — {formatTokens(localConfig.maxTokens ?? 4096)}
                      </label>
                      {(() => {
                        const steps = [2048, 4096, 8192, 16384, 32768, 65536, 131072] as const;
                        const labels = ['2K', '4K', '8K', '16K', '32K', '64K', '128K'];
                        const currentVal = localConfig.maxTokens ?? 4096;
                        const idx = steps.indexOf(currentVal as typeof steps[number]);
                        const sliderIdx = idx >= 0 ? idx : 1;
                        return (<>
                          <input
                            type="range"
                            min={0}
                            max={steps.length - 1}
                            step={1}
                            value={sliderIdx}
                            onChange={(e) =>
                              setLocalConfig({ ...localConfig, maxTokens: steps[Number(e.target.value)] })
                            }
                            className="w-full accent-accent"
                          />
                          <div className="flex justify-between text-xs text-text-tertiary mt-0.5">
                            {labels.map((l) => <span key={l}>{l}</span>)}
                          </div>
                        </>);
                      })()}
                      <p className="text-xs text-text-tertiary mt-1">
                        {t('max_tokens_hint')}
                      </p>
                    </div>
                  )}

                  {!PROVIDERS_LOCKED && (<>
                  {/* GLiNER local NER */}
                  <div className="border-t border-border-default pt-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium text-text-secondary">
                        {t('gliner_title')}
                      </span>
                      <button
                        onClick={() => setGLiNERConfig({ enabled: !glinerConfig.enabled })}
                        style={{ width: 36, height: 20, borderRadius: 10, position: 'relative', flexShrink: 0, backgroundColor: glinerConfig.enabled ? 'var(--color-accent, #2563eb)' : '#9ca3af', transition: 'background-color 0.15s' }}
                      >
                        <span
                          style={{ width: 16, height: 16, borderRadius: 8, position: 'absolute', top: 2, left: glinerConfig.enabled ? 18 : 2, transition: 'left 0.15s', backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.15)' }}
                        />
                      </button>
                    </div>
                    <p className="text-xs text-text-tertiary mb-3">
                      {t('gliner_desc')}
                    </p>
                    {glinerConfig.enabled && (
                      <div className="space-y-3">
                        <div>
                          <label className="block text-xs font-medium text-text-secondary mb-1">
                            {t('gliner_threshold')}
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              type="range"
                              min={0.3}
                              max={0.9}
                              step={0.05}
                              value={glinerConfig.threshold}
                              onChange={(e) => setGLiNERConfig({ threshold: parseFloat(e.target.value) })}
                              className="flex-1"
                            />
                            <span className="text-xs text-text-secondary w-8 text-right">
                              {glinerConfig.threshold.toFixed(2)}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {glinerStatus === 'idle' || glinerStatus === 'error' ? (
                            <button
                              onClick={async () => {
                                setGLiNERStatus('loading');
                                try {
                                  await initGLiNER(glinerConfig);
                                } catch { /* status handled by store callback */ }
                              }}
                              className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
                            >
                              {t('gliner_load')}
                            </button>
                          ) : glinerStatus === 'loading' ? (
                            <div className="flex-1 space-y-1">
                              <div className="flex items-center gap-2 text-xs text-text-secondary">
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <span>{t('gliner_loading')}</span>
                                {glinerProgress > 0 && <span>{glinerProgress}%</span>}
                              </div>
                              {glinerProgress > 0 && (
                                <div className="w-full h-1.5 bg-bg-tertiary rounded overflow-hidden">
                                  <div
                                    className="h-full bg-accent rounded transition-all duration-300"
                                    style={{ width: `${glinerProgress}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <Check className="w-3 h-3 text-success" />
                              <span className="text-xs text-success">{t('gliner_ready')}</span>
                              <button
                                onClick={() => {
                                  terminateGLiNER();
                                  setGLiNERStatus('idle');
                                }}
                                className="ml-2 text-xs text-text-tertiary hover:text-text-primary"
                              >
                                {t('gliner_unload')}
                              </button>
                            </div>
                          )}
                        </div>
                        {glinerStatus === 'error' && (
                          <p className="text-xs text-error">{t('gliner_error')}</p>
                        )}
                      </div>
                    )}
                  </div>
                  </>)}

                </div>
              </details>
            </div>
          )}

          {activeTab === 'privacy' && (
            <div className="space-y-4">
              {localConfig.provider !== 'transformersjs' && (
                <div>
                  <label className="block text-xs font-medium text-text-secondary mb-1">
                    {t('endpoint_scope')}
                  </label>
                  {lockedScope ? (
                    <p className="text-sm text-text-primary">
                      {t('endpoint_scope_locked', { scope: t(`endpoint_scope_${lockedScope}`) })}
                    </p>
                  ) : (
                    <select
                      value={localConfig.endpointScope ?? 'auto'}
                      onChange={(e) => {
                        const v = e.target.value;
                        setLocalConfig({
                          ...localConfig,
                          endpointScope: v === 'local' || v === 'remote' ? v : undefined,
                        });
                      }}
                      className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                    >
                      <option value="auto">
                        {t('endpoint_scope_auto', { scope: t(`endpoint_scope_${deducedEndpointScope(localConfig)}`) })}
                      </option>
                      {canDeclareLocal(localConfig) && (
                        <option value="local">{capitalize(t('endpoint_scope_local'))}</option>
                      )}
                      <option value="remote">{capitalize(t('endpoint_scope_remote'))}</option>
                    </select>
                  )}
                  <p className="mt-1 text-xs text-text-tertiary">
                    {canDeclareLocal(localConfig) ? t('endpoint_scope_hint') : t('endpoint_scope_vendor')}
                  </p>
                </div>
              )}
              {isRemote ? (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-text-primary">{t('cloud_preview')}</span>
                    <button
                      onClick={() => setCloudPreviewEnabled(!cloudPreviewEnabled)}
                      style={{ width: 36, height: 20, borderRadius: 10, position: 'relative', flexShrink: 0, backgroundColor: cloudPreviewEnabled ? 'var(--color-accent, #2563eb)' : '#9ca3af', transition: 'background-color 0.15s' }}
                    >
                      <span
                        style={{ width: 16, height: 16, borderRadius: 8, position: 'absolute', top: 2, left: cloudPreviewEnabled ? 18 : 2, transition: 'left 0.15s', backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.15)' }}
                      />
                    </button>
                  </div>
                  <p className="text-xs text-warning">
                    {t('cloud_warning')}
                  </p>
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-text-primary">{t('sanitization_enabled')}</span>
                    <button
                      onClick={() => setSanitizationEnabled(!sanitizationEnabled)}
                      style={{ width: 36, height: 20, borderRadius: 10, position: 'relative', flexShrink: 0, backgroundColor: sanitizationEnabled ? 'var(--color-accent, #2563eb)' : '#9ca3af', transition: 'background-color 0.15s' }}
                    >
                      <span
                        style={{ width: 16, height: 16, borderRadius: 8, position: 'absolute', top: 2, left: sanitizationEnabled ? 18 : 2, transition: 'left 0.15s', backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.15)' }}
                      />
                    </button>
                  </div>
                  {sanitizationEnabled && (
                    <div>
                      <label className="block text-xs font-medium text-text-secondary mb-1">
                        {t('sanitization_mode')}
                      </label>
                      <select
                        value={sanitizationMode}
                        onChange={(e) => setSanitizationMode(e.target.value as 'pseudonymize' | 'redact')}
                        className="w-full px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary"
                      >
                        <option value="pseudonymize">{t('sanitization_pseudonymize')}</option>
                        <option value="redact">{t('sanitization_redact')}</option>
                      </select>
                    </div>
                  )}
                  <p className="text-xs text-text-secondary">
                    {t('sanitization_hint')}
                  </p>
                </>
              ) : (
                declaredLocal ? (
                <p className="text-xs text-text-secondary">
                  {t('privacy_declared_local')}
                </p>
                ) : (
                <div className="flex flex-col items-center gap-3 py-6 text-center">
                  <Shield className="w-6 h-6 text-success" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-text-primary">
                      {t('privacy_local_title')}
                    </p>
                    <p className="text-xs text-text-secondary">
                      {t('privacy_local_1')}
                    </p>
                    <p className="text-xs text-text-secondary">
                      {t('privacy_local_2')}
                    </p>
                  </div>
                </div>
                )
              )}
              <div className="pt-3 border-t border-border-default">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-text-primary">{t('tool_log_setting')}</span>
                  <button
                    onClick={() => setToolLogVisible(!toolLogVisible)}
                    style={{ width: 36, height: 20, borderRadius: 10, position: 'relative', flexShrink: 0, backgroundColor: toolLogVisible ? 'var(--color-accent, #2563eb)' : '#9ca3af', transition: 'background-color 0.15s' }}
                  >
                    <span
                      style={{ width: 16, height: 16, borderRadius: 8, position: 'absolute', top: 2, left: toolLogVisible ? 18 : 2, transition: 'left 0.15s', backgroundColor: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.15)' }}
                    />
                  </button>
                </div>
                <p className="mt-1 text-xs text-text-tertiary">{t('tool_log_setting_hint')}</p>
                {!clearLogConfirm ? (
                  <button
                    onClick={() => { setClearLogConfirm(true); setClearedLogs(null); }}
                    className="mt-2 flex items-center gap-1.5 text-xs text-text-tertiary hover:text-error"
                  >
                    <Trash2 className="w-3 h-3" />
                    {t('tool_log_clear')}
                  </button>
                ) : (
                  <div className="mt-2 space-y-2">
                    <p className="text-xs text-error">{t('tool_log_clear_confirm')}</p>
                    <div className="flex gap-2">
                      <button
                        onClick={async () => {
                          const n = await clearToolLogs();
                          setClearLogConfirm(false);
                          setClearedLogs(n);
                        }}
                        className="px-3 py-1 text-xs font-medium text-white bg-error rounded hover:bg-error/90"
                      >
                        {t('tool_log_clear_yes')}
                      </button>
                      <button
                        onClick={() => setClearLogConfirm(false)}
                        className="px-3 py-1 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
                      >
                        {t('cancel')}
                      </button>
                    </div>
                  </div>
                )}
                {clearedLogs !== null && (
                  <p className="mt-1 text-xs text-text-secondary">{t('tool_log_cleared', { count: clearedLogs })}</p>
                )}
              </div>

              {/* Purge all data */}
              <div className="border-t border-border-default pt-4">
                {!purgeConfirm ? (
                  <button
                    onClick={() => setPurgeConfirm(true)}
                    className="flex items-center gap-1.5 text-xs text-text-tertiary hover:text-error"
                  >
                    <Trash2 className="w-3 h-3" />
                    {t('purge_data')}
                  </button>
                ) : (
                  <div className="space-y-2">
                    <p className="text-xs text-error">{t('purge_confirm')}</p>
                    <div className="flex gap-2">
                      <button
                        onClick={async () => {
                          setPurging(true);
                          await purgeAllData();
                          resetToDefaults();
                          setPurging(false);
                          setPurgeConfirm(false);
                          setShowSynapseConfig(false);
                        }}
                        disabled={purging}
                        className="px-3 py-1 text-xs font-medium text-white bg-error rounded hover:bg-error/90 disabled:opacity-50"
                      >
                        {purging ? t('purging') : t('purge_yes')}
                      </button>
                      <button
                        onClick={() => setPurgeConfirm(false)}
                        className="px-3 py-1 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
                      >
                        {t('cancel')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === 'tags' && <TagMappingPanel />}
        </div>

        {/* Footer */}
        <div className="flex gap-2 px-6 py-4 border-t border-border-default shrink-0">
          <button
            onClick={handleClose}
            className="flex-1 px-4 py-2 text-sm border border-border-default rounded hover:bg-bg-secondary text-text-primary"
          >
            {t('cancel')}
          </button>
          <button
            onClick={handleSave}
            className="flex-1 px-4 py-2 text-sm font-medium text-white bg-accent rounded hover:bg-accent/90"
          >
            {t('save')}
          </button>
        </div>
      </div>
    </div>
  );
}
