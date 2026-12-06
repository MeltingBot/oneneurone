// ─── OneNeurone Plugin Entry Point (Workspace Mode) ─────────
//
// This is the workspace-mode entry point. It:
//   1. Imports ZN APIs directly (available in workspace/monorepo)
//   2. Populates the hostAPI bridge
//   3. Calls the shared registerSlots()
//
// For external plugin mode, see plugin-external.ts.

// ─── Workspace-mode ZN imports ──────────────────────────────

import { pluginAPI as _pluginAPI } from 'zeroneurone-app/src/plugins/pluginAPI.ts';
import {
  registerPlugin as _registerPlugin,
  registerPlugins as _registerPlugins,
  unregisterPlugin as _unregisterPlugin,
} from 'zeroneurone-app/src/plugins/pluginRegistry.ts';
import _i18n from 'zeroneurone-app/src/i18n.ts';
import { useDossierStore as _useDossierStore } from 'zeroneurone-app/src/stores/index.ts';
import { useSelectionStore as _useSelectionStore } from 'zeroneurone-app/src/stores/index.ts';
import { useViewStore as _useViewStore } from 'zeroneurone-app/src/stores/index.ts';
import { useReportStore as _useReportStore } from 'zeroneurone-app/src/stores/index.ts';
import { useInsightsStore as _useInsightsStore } from 'zeroneurone-app/src/stores/index.ts';
import { useTabStore as _useTabStore } from 'zeroneurone-app/src/stores/index.ts';
import { useTagSetStore as _useTagSetStore } from 'zeroneurone-app/src/stores/index.ts';
import { useUIStore as _useUIStore } from 'zeroneurone-app/src/stores/index.ts';
import { useQueryStore as _useQueryStore } from 'zeroneurone-app/src/stores/index.ts';
import {
  elementRepository as _elementRepository,
  linkRepository as _linkRepository,
  dossierRepository as _dossierRepository,
} from 'zeroneurone-app/src/db/repositories/index.ts';
import { db as _db } from 'zeroneurone-app/src/db/database.ts';
import { fileService as _fileService } from 'zeroneurone-app/src/services/fileService.ts';
import { generateUUID as _generateUUID } from 'zeroneurone-app/src/utils/index.ts';

// ─── Bridge + shared registration ───────────────────────────

import { setHostAPI } from './hostAPI.ts';
import { registerSlots } from './plugin-slots.ts';
import { emitFromPlugin as _emitFromPlugin } from 'zeroneurone-app/src/plugins/pluginEventBus.ts';
import { getPluginWriteLock as _getPluginWriteLock } from 'zeroneurone-app/src/utils/dossierLock.ts';

// ─── Workspace entry point ──────────────────────────────────

export async function initOneNeurone(): Promise<void> {
  // Workspace mode: ZN's raw pluginServices takes the provider's id first.
  const rawPS = (_pluginAPI as any).pluginServices;
  const pluginServices = rawPS
    ? {
        provide: (name: string, impl: { version: number }) => rawPS.provide('oneneurone', name, impl),
        get: rawPS.get,
        subscribe: rawPS.subscribe,
        getVersion: rawPS.getVersion,
        use: rawPS.use,
      }
    : undefined;

  setHostAPI({
    registerPlugin: _registerPlugin as any,
    registerPlugins: _registerPlugins as any,
    unregisterPlugin: _unregisterPlugin as any,
    i18n: _i18n,
    stores: {
      useDossierStore: _useDossierStore,
      useSelectionStore: _useSelectionStore,
      useViewStore: _useViewStore,
      useReportStore: _useReportStore,
      useInsightsStore: _useInsightsStore,
      useTabStore: _useTabStore,
      useTagSetStore: _useTagSetStore,
      useUIStore: _useUIStore,
      useQueryStore: _useQueryStore,
    },
    repositories: {
      elementRepository: _elementRepository,
      linkRepository: _linkRepository,
      dossierRepository: _dossierRepository,
    },
    db: _db,
    fileService: _fileService,
    generateUUID: _generateUUID,
    icons: _pluginAPI.icons,
    encryption: _pluginAPI.encryption,
    features: _pluginAPI.features,
    pluginServices,
    filterOutcome: (_pluginAPI as any).filterOutcome,
    // ZNQuery evaluation for the graph tools (ZN `features.queryEngine`)
    query: (_pluginAPI as any).query,
    // DataLake reads for the discussion's tools (ZN with NeuroneDB, `features.datalake`)
    datalake: (_pluginAPI as any).datalake,
    basePath: (_pluginAPI as any).basePath,
    // The raw API cannot emit for a plugin: use the bus directly, under our prefix
    events: { emit: (type, dossierId, meta, entityId) => _emitFromPlugin('oneneurone', type, dossierId, meta, entityId) },
    writeLock: { current: _getPluginWriteLock },
  });

  await registerSlots();
}

// Modals (SynapseConfig, CrossAnalysisModal) are rendered inside CortexToggle
// which is always mounted via the header:right slot — no re-exports needed.
