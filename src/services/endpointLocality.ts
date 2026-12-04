// ─── Endpoint locality ──────────────────────────────────────
//
// Whether a model endpoint counts as local or remote, for the privacy
// features (context preview, pseudonymization). It depends on where the data
// goes, not on the provider type: an Ollama server on another machine is
// remote. Rules, in order:
//   1. In-browser model: local.
//   2. Qualification set on the configuration (by the deployment in a locked
//      build, otherwise by the user).
//   3. Default: local only when the address is this machine.

import type { SynapseConfig, EndpointScope } from '../types/neurone.ts';

const LOOPBACK_HOSTS = new Set(['localhost', '::1', '[::1]']);

/** Whether the endpoint's address is this machine (loopback). Unparseable → false. */
export function isLoopbackEndpoint(endpoint: string): boolean {
  let host: string;
  try {
    host = new URL(endpoint.trim()).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host.endsWith('.localhost')) return true;
  // 127.0.0.0/8
  return /^127(\.\d{1,3}){3}$/.test(host);
}

/** Scope deduced from the address alone, ignoring any explicit qualification */
export function deducedEndpointScope(config: Pick<SynapseConfig, 'provider' | 'endpoint'>): EndpointScope {
  if (config.provider === 'transformersjs') return 'local';
  return isLoopbackEndpoint(config.endpoint) ? 'local' : 'remote';
}

/** Providers that are a vendor's service: they can never be declared local
 *  (a loopback address, e.g. a local proxy, still counts as local). */
const VENDOR_PROVIDERS = new Set(['anthropic', 'openai', 'mistral']);

/** Whether the qualification can be set to local on this configuration */
export function canDeclareLocal(config: Pick<SynapseConfig, 'provider'>): boolean {
  return !VENDOR_PROVIDERS.has(config.provider);
}

/** Scope in force: explicit qualification first, then the address */
export function endpointScope(config: Pick<SynapseConfig, 'provider' | 'endpoint' | 'endpointScope'>): EndpointScope {
  if (config.provider === 'transformersjs') return 'local';
  if (config.endpointScope === 'remote') return 'remote';
  if (config.endpointScope === 'local' && canDeclareLocal(config)) return 'local';
  return deducedEndpointScope(config);
}

/** Data sent to this endpoint leaves the machine (or the declared local network) */
export function isRemoteEndpoint(config: Pick<SynapseConfig, 'provider' | 'endpoint' | 'endpointScope'>): boolean {
  return endpointScope(config) === 'remote';
}
