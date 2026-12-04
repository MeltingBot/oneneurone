// ─── Build options ────────────────────────────────────────────
//
// Generic options a host may set when it builds OneNeurone (see
// vite.config.plugin.ts). Nothing here names a host or a provider: in a
// locked build, the only provider is described at run time by
// plugins/oneneurone.config.json, served with the app:
//
//   { "provider": { "label": "…", "endpoint": "https://…/v1",
//                   "models": ["…"], "defaultModel": "…",
//                   "apiKeyUrl": "https://…", "contextWindow": 32000 } }
//
// Its endpoint is OpenAI-compatible (Bearer key, /chat/completions, /models)
// and is treated as a remote provider: pseudonymisation stays on.

import type { SynapseConfig, EndpointScope } from './types/neurone.ts';

/** A single provider, described by the host; every other engine is left out */
export const PROVIDERS_LOCKED: boolean = __ON_PROVIDERS__ === 'locked';

/** Analysis across several dossiers */
export const CROSS_ANALYSIS_ENABLED: boolean = __ON_CROSS_ANALYSIS__;

export interface LockedProvider {
  /** Name shown to the user */
  label: string;
  /** OpenAI-compatible base URL or /chat/completions URL */
  endpoint: string;
  /** Models offered; empty = ask the endpoint (/models) */
  models: string[];
  defaultModel?: string;
  /** Page where each user gets a personal key */
  apiKeyUrl?: string;
  /** Context window of the models, in tokens */
  contextWindow?: number;
  /** Local/remote qualification fixed by the deployment (`"scope"` in
   *  oneneurone.config.json); the user cannot change it. Unset = the user
   *  qualifies, by default from the address. */
  scope?: EndpointScope;
}

let lockedProvider: LockedProvider | null = null;
let lockedError: string | null = null;

/** Read plugins/oneneurone.config.json (locked build only). No fallback: without it, nothing is sent. */
export async function loadLockedProvider(basePath: string): Promise<void> {
  if (!PROVIDERS_LOCKED) return;
  try {
    const res = await fetch(`${basePath}plugins/oneneurone.config.json`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json())?.provider;
    if (!raw || typeof raw.endpoint !== 'string' || !raw.endpoint) throw new Error('provider.endpoint missing');
    lockedProvider = {
      label: typeof raw.label === 'string' && raw.label ? raw.label : raw.endpoint,
      endpoint: raw.endpoint,
      models: Array.isArray(raw.models) ? raw.models.filter((m: unknown) => typeof m === 'string') : [],
      defaultModel: typeof raw.defaultModel === 'string' ? raw.defaultModel : undefined,
      apiKeyUrl: typeof raw.apiKeyUrl === 'string' ? raw.apiKeyUrl : undefined,
      contextWindow: typeof raw.contextWindow === 'number' ? raw.contextWindow : undefined,
      scope: raw.scope === 'local' || raw.scope === 'remote' ? raw.scope : undefined,
    };
    lockedError = null;
  } catch (err) {
    lockedProvider = null;
    lockedError = `plugins/oneneurone.config.json: ${err instanceof Error ? err.message : String(err)}`;
    console.warn('[OneNeurone] locked provider unavailable —', lockedError);
  }
}

export function getLockedProvider(): LockedProvider | null {
  return lockedProvider;
}

/** Why the locked provider could not be read, or null */
export function getLockedProviderError(): string | null {
  return lockedError;
}

/**
 * The configuration in force in a locked build: the host's endpoint, always,
 * with the user's own key and model choice kept from what they saved.
 * Null when the host's description is missing.
 */
export function toLockedConfig(saved: SynapseConfig | null): SynapseConfig | null {
  const p = lockedProvider;
  if (!p) return null;
  const model = saved?.model && (p.models.length === 0 || p.models.includes(saved.model))
    ? saved.model
    : p.defaultModel ?? p.models[0] ?? '';
  return {
    provider: 'custom',
    endpoint: p.endpoint,
    model,
    apiKey: saved?.apiKey ?? '',
    temperature: saved?.temperature ?? 0.3,
    maxTokens: saved?.maxTokens ?? 4096,
    contextFormat: saved?.contextFormat === 'browser' ? 'text' : (saved?.contextFormat ?? 'text'),
    reasoningEffort: saved?.reasoningEffort,
    endpointScope: p.scope ?? saved?.endpointScope,
  };
}

/** Name of the provider in use, for labels (never a vendor name in a locked build) */
export function providerLabel(): string | null {
  return PROVIDERS_LOCKED ? (lockedProvider?.label ?? null) : null;
}
