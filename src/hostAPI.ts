// ─── Host API Bridge ──────────────────────────────────────────
//
// Provides access to ZN APIs at runtime. Populated at init time:
//   - Workspace mode: from direct ZN imports (plugin.ts → initOneNeurone)
//   - External plugin mode: from register(api)  (plugin-external.ts)
//
// All ON source files import from here instead of ZN directly.
// Type-only imports from ZN are kept as-is (stripped at build).

import type { i18n as I18nInstance } from 'i18next';
import type { LakeAPI } from './services/graphTools/lakeTools.ts';

/**
 * Runtime contract — what OneNeurone needs from ZeroNeurone.
 *
 * Stores are Zustand hooks (callable as React hooks + .getState() / .subscribe()).
 * Repositories expose async query methods.
 */
export interface HostAPI {
  // ─── Plugin registration ──────────────────────────────────
  registerPlugin: (slot: string, extension: any, pluginId?: string) => void;
  registerPlugins: (slot: string, extensions: any[], pluginId?: string) => void;
  unregisterPlugin: (slot: string, predicate: (ext: any) => boolean) => void;

  // ─── i18n ─────────────────────────────────────────────────
  i18n: I18nInstance;

  // ─── Zustand stores ───────────────────────────────────────
  stores: {
    useDossierStore: any;
    useSelectionStore: any;
    useViewStore: any;
    useReportStore: any;
    useInsightsStore: any;
    useTabStore?: any;
    useTagSetStore?: any;
    useUIStore?: any;
    /** ZN query filter (isFilterActive, matchingElementIds, matchingLinkIds) — ZN 2.70.1+ */
    useQueryStore?: any;
  };

  // ─── Dexie repositories ───────────────────────────────────
  repositories: {
    elementRepository: any;
    linkRepository: any;
    dossierRepository: any;
  };

  // ─── Dexie database instance ──────────────────────────────
  db: any;

  // ─── File service (OPFS) ──────────────────────────────────
  fileService: any;

  // ─── Utilities ────────────────────────────────────────────
  generateUUID: () => string;

  // ─── Lucide icons (PascalCase names, same set as ZN) ──────
  icons?: Record<string, any>;

  // ─── Encryption (optional — ZN 2.16+) ────────────────────
  encryption?: EncryptionPluginAPI;

  // ─── Host capabilities (optional — ZN 2.62+) ──────────────
  /** `sourceLinks`: Source fields render `[label](asset:<hash>)` / `[label](https://…)` as links */
  features?: { sourceLinks?: boolean; sourceSchemes?: boolean; pluginServices?: boolean; filterOutcome?: boolean; queryEngine?: boolean; datalake?: number };

  // ─── What the views show (optional — ZN 2.71+) ────────────
  /** Elements kept by the filters panel and the query applied on the canvas */
  filterOutcome?: () => { total: number; shownIds: string[]; filterCount: number; queryCount: number | null };

  // ─── ZNQuery evaluation without touching the canvas (optional — ZN 2.88.2+, `features.queryEngine`) ──
  query?: {
    vocabulary?(): { fields: string[]; operators: string[] };
    parse(text: string): { ok: true } | { ok: false; error: { message: string; position: number; expected?: string } };
    evaluate(text: string, options?: { within?: Iterable<string> }):
      { elementIds: string[]; linkIds: string[] } | { error: { message: string; position: number; expected?: string } };
  };

  // ─── DataLake of a dossier (optional — ZN with NeuroneDB, `features.datalake`: contract version) ──
  /** Read by the discussion's DataLake tools (contract 6: get, contacts, query) */
  datalake?: LakeAPI;

  // ─── Path the app is served from (ZN 2.62+), e.g. "/" or "/zeroneurone/" ──
  basePath?: string;

  // ─── Event bus (optional — ZN 2.83+): emit `oneneurone:<name>` events ──
  events?: {
    emit?: (type: string, dossierId: string, meta?: Record<string, unknown>, entityId?: string) => void;
  };

  // ─── Write lock (optional — ZN 2.84+): reason writes are suspended, or null ──
  writeLock?: {
    current: () => string | null;
  };

  // ─── Services between plugins (optional — ZN 2.64+) ───────
  /** Scoped: what OneNeurone provides is its own (names start with "oneneurone:"). */
  pluginServices?: PluginServices;
}

export interface PluginServices {
  provide: <T extends { version: number }>(name: string, impl: T) => { revoke: () => void; changed: () => void };
  get: <T>(name: string) => T | undefined;
  subscribe: (cb: () => void) => () => void;
  getVersion: () => number;
  /** React hook */
  use: <T>(name: string) => T | undefined;
}

/**
 * Subset of ZN's EncryptionPluginAPI needed by OneNeurone.
 * Kept minimal to avoid tight coupling with ZN internals.
 */
export interface EncryptionPluginAPI {
  isEnabled: () => boolean;
  applyToDatabase: (db: any, tables: string[]) => void;
  onReady: (cb: () => void) => () => void;
  onLock: (cb: () => void) => () => void;
  onBeforeDisable: (cb: (decryptRecord: (record: unknown) => unknown) => Promise<void>) => () => void;
}

// ─── Singleton ──────────────────────────────────────────────

let _api: HostAPI | null = null;

/** Set the host API reference. Must be called once before any ON code runs. */
export function setHostAPI(api: HostAPI): void {
  _api = api;
}

/** Get the host API. Throws if not yet initialized. */
export function getHostAPI(): HostAPI {
  if (!_api) throw new Error('OneNeurone: hostAPI not initialized. Call setHostAPI() first.');
  return _api;
}
