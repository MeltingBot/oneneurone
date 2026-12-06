// ─── OneNeurone External Plugin Entry Point ─────────────────
//
// Loaded by ZN's pluginLoaderService from /plugins/oneneurone.js.
// ZN calls `register(api)` with its pluginAPI object.
//
// This module:
//   1. Maps the pluginAPI to our HostAPI bridge
//   2. Calls the shared registerSlots()
//
// The workspace-mode entry point is plugin.ts → initOneNeurone().

import { setHostAPI } from './hostAPI.ts';
import { registerSlots } from './plugin-slots.ts';
// Utilities ZN's stylesheet may not hold (see plugin-utilities.css).
import utilitiesCss from './plugin-utilities.css?inline';

import type { HostAPI } from './hostAPI.ts';

/**
 * External plugin entry point.
 *
 * Called by ZN's plugin loader: `mod.register(pluginAPI)`.
 * The `api` parameter is the `pluginAPI` object from
 * `zeroneurone/src/plugins/pluginAPI.ts`.
 */
function injectUtilities(): void {
  if (document.getElementById('oneneurone-utilities')) return;
  const style = document.createElement('style');
  style.id = 'oneneurone-utilities';
  style.textContent = utilitiesCss;
  document.head.appendChild(style);
}

export async function register(api: any): Promise<void> {
  injectUtilities();
  // Map pluginAPI shape → HostAPI shape
  const hostAPI: HostAPI = {
    registerPlugin: api.registerPlugin,
    registerPlugins: api.registerPlugins,
    unregisterPlugin: api.unregisterPlugin,
    i18n: api.i18n,
    stores: api.stores,
    repositories: api.repositories,
    db: api.db,
    fileService: api.fileService,
    generateUUID: api.generateUUID,
    icons: api.icons,
    // Chiffrement natif ZN (optionnel — ZN 2.16+)
    encryption: api.encryption,
    features: api.features,
    // Services between plugins (ZN 2.64+): MarkNeurone passages, extraction from its reader
    pluginServices: api.pluginServices,
    // What the views show, filters + query (ZN 2.71+)
    filterOutcome: api.filterOutcome,
    // ZNQuery evaluation for the graph tools (when ZN exposes it, `features.queryEngine`)
    query: api.query,
    // DataLake reads for the discussion's tools (ZN with NeuroneDB, `features.datalake`)
    datalake: api.datalake,
    basePath: api.basePath,
    // Event bus and write lock: requests to a model are reported, and refused
    // while the host suspends writes (ZN 2.83+ / 2.84+)
    events: api.events,
    writeLock: api.writeLock,
  };

  setHostAPI(hostAPI);
  await registerSlots();
}
