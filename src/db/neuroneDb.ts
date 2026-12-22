import Dexie from 'dexie';
import type { Table } from 'dexie';
import type { NeuroneConversation, SynapseConfig, ExtractionResult, Impulse, CrossAnalysisResult, CoherenceReport, CustomReportTemplate, DialoguePrefs, DocumentRef } from '../types/neurone.ts';
import { cleanReference } from '../utils/sourceAnchors.ts';
import { seal, unseal, isSealed, destroySealKey } from '../services/cryptoService.ts';
import type { EncryptionPluginAPI } from '../hostAPI.ts';

// ─── Per-dossier synapse override ──────────────────────

export interface DossierSynapseOverride {
  dossierId: string;
  config: SynapseConfig;
}

class NeuroneDatabase extends Dexie {
  conversations!: Table<NeuroneConversation, string>;
  synapseOverrides!: Table<DossierSynapseOverride, string>;
  extractions!: Table<ExtractionResult, string>;
  impulses!: Table<Impulse, string>;
  crossAnalyses!: Table<CrossAnalysisResult, string>;
  coherenceReports!: Table<CoherenceReport, string>;
  reportTemplates!: Table<CustomReportTemplate, string>;
  dialoguePrefs!: Table<DialoguePrefs, string>;
  documentRefs!: Table<DocumentRef, [string, string]>;

  constructor() {
    super('oneneurone');

    this.version(1).stores({
      conversations: 'id, investigationId, updatedAt',
    });

    this.version(2).stores({
      conversations: 'id, investigationId, updatedAt',
      synapseOverrides: 'investigationId',
    });

    this.version(3).stores({
      conversations: 'id, investigationId, updatedAt',
      synapseOverrides: 'investigationId',
      extractions: 'id, investigationId, createdAt',
    });

    this.version(4).stores({
      conversations: 'id, investigationId, updatedAt',
      synapseOverrides: 'investigationId',
      extractions: 'id, investigationId, createdAt',
      impulses: 'id, investigationId, type, dismissed, createdAt',
    });

    this.version(5).stores({
      conversations: 'id, investigationId, updatedAt',
      synapseOverrides: 'investigationId',
      extractions: 'id, investigationId, createdAt',
      impulses: 'id, investigationId, type, dismissed, createdAt',
      crossAnalyses: 'id, createdAt',
    });

    this.version(6).stores({
      conversations: 'id, investigationId, updatedAt',
      synapseOverrides: 'investigationId',
      extractions: 'id, investigationId, createdAt',
      impulses: 'id, investigationId, type, dismissed, createdAt',
      crossAnalyses: 'id, createdAt',
      coherenceReports: 'id, investigationId, analyzedAt',
    });

    // v7: rename investigationId → dossierId in all tables
    // For synapseOverrides, keep same PK field name in Dexie (it's opaque),
    // but migrate the record field from investigationId to dossierId.
    // Dexie doesn't support changing primary keys, so we keep the PK as-is
    // and add dossierId as a new index. The actual PK column stays 'investigationId'
    // in the underlying IDB store — we just ensure our code reads/writes dossierId.
    this.version(7).stores({
      conversations: 'id, dossierId, updatedAt',
      synapseOverrides: 'investigationId, dossierId',
      extractions: 'id, dossierId, createdAt',
      impulses: 'id, dossierId, type, dismissed, createdAt',
      crossAnalyses: 'id, createdAt',
      coherenceReports: 'id, dossierId, analyzedAt',
    }).upgrade(async (tx) => {
      // Migrate investigationId → dossierId in all tables
      const tables = ['conversations', 'extractions', 'impulses', 'coherenceReports'];
      for (const tableName of tables) {
        await tx.table(tableName).toCollection().modify((record: any) => {
          if (record.investigationId !== undefined && record.dossierId === undefined) {
            record.dossierId = record.investigationId;
            delete record.investigationId;
          }
        });
      }
      // Migrate synapseOverrides: copy investigationId to dossierId
      await tx.table('synapseOverrides').toCollection().modify((record: any) => {
        if (record.investigationId !== undefined && record.dossierId === undefined) {
          record.dossierId = record.investigationId;
        }
      });
    });

    // v8: analyst-defined report templates + per-dossier dialogue instructions
    this.version(8).stores({
      conversations: 'id, dossierId, updatedAt',
      synapseOverrides: 'investigationId, dossierId',
      extractions: 'id, dossierId, createdAt',
      impulses: 'id, dossierId, type, dismissed, createdAt',
      crossAnalyses: 'id, createdAt',
      coherenceReports: 'id, dossierId, analyzedAt',
      reportTemplates: 'id, updatedAt',
      dialoguePrefs: 'dossierId',
    });

    // v9: analyst-given document references (provenance in `source` fields)
    this.version(9).stores({
      conversations: 'id, dossierId, updatedAt',
      synapseOverrides: 'investigationId, dossierId',
      extractions: 'id, dossierId, createdAt',
      impulses: 'id, dossierId, type, dismissed, createdAt',
      crossAnalyses: 'id, createdAt',
      coherenceReports: 'id, dossierId, analyzedAt',
      reportTemplates: 'id, updatedAt',
      dialoguePrefs: 'dossierId',
      documentRefs: '[dossierId+sourceKey], dossierId',
    });
  }
}

export const neuroneDb = new NeuroneDatabase();

// ─── Conversation CRUD (multi-conversation per investigation) ─

export async function listConversations(
  dossierId: string,
): Promise<NeuroneConversation[]> {
  return neuroneDb.conversations
    .where('dossierId')
    .equals(dossierId)
    .reverse()
    .sortBy('updatedAt');
}

export async function getConversation(
  id: string,
): Promise<NeuroneConversation | undefined> {
  return neuroneDb.conversations.get(id);
}

export async function saveConversation(
  conversation: NeuroneConversation,
): Promise<void> {
  await neuroneDb.conversations.put(conversation);
}

/** A message without its tool log (what the tools sent to the model) */
export function withoutToolLog<T extends { toolLog?: unknown; toolInfo?: unknown }>(m: T): T {
  if (m.toolLog === undefined && m.toolInfo === undefined) return m;
  const { toolLog: _log, toolInfo: _info, ...rest } = m;
  return rest as T;
}

/**
 * Remove the tool logs from every saved conversation, answers kept.
 * Returns the number of answers that had one.
 */
export async function clearToolLogs(): Promise<number> {
  let count = 0;
  for (const conv of await neuroneDb.conversations.toArray()) {
    let changed = false;
    const messages = conv.messages.map((m) => {
      const cleaned = withoutToolLog(m);
      if (cleaned !== m) { changed = true; count++; }
      return cleaned;
    });
    if (changed) await neuroneDb.conversations.put({ ...conv, messages });
  }
  return count;
}

export async function deleteConversation(id: string): Promise<void> {
  await neuroneDb.conversations.delete(id);
}

export async function deleteAllConversations(
  dossierId: string,
): Promise<void> {
  await neuroneDb.conversations
    .where('dossierId')
    .equals(dossierId)
    .delete();
}

// ─── Synapse config persistence ──────────────────────────────
//
// apiKey is sealed (AES-GCM) before storage, unsealed on load.
// Legacy plaintext values are read transparently and re-sealed on next save.

const GLOBAL_CONFIG_KEY = 'oneneurone:synapseConfig';

async function sealConfig(config: SynapseConfig): Promise<SynapseConfig> {
  if (!config.apiKey) return config;
  return { ...config, apiKey: await seal(config.apiKey) };
}

async function unsealConfig(config: SynapseConfig): Promise<SynapseConfig> {
  if (!config.apiKey) return config;
  return { ...config, apiKey: await unseal(config.apiKey) };
}

export async function loadGlobalSynapseConfig(): Promise<SynapseConfig | null> {
  try {
    const raw = localStorage.getItem(GLOBAL_CONFIG_KEY);
    if (!raw) return null;
    const config = JSON.parse(raw) as SynapseConfig;
    return unsealConfig(config);
  } catch {
    return null;
  }
}

export async function saveGlobalSynapseConfig(config: SynapseConfig | null): Promise<void> {
  if (config) {
    const sealed = await sealConfig(config);
    localStorage.setItem(GLOBAL_CONFIG_KEY, JSON.stringify(sealed));
  } else {
    localStorage.removeItem(GLOBAL_CONFIG_KEY);
  }
}

// ─── Per-provider config persistence ────────────────────────

const PROVIDER_CONFIG_PREFIX = 'oneneurone:providerConfig:';

export async function loadProviderConfig(provider: string): Promise<SynapseConfig | null> {
  try {
    const raw = localStorage.getItem(PROVIDER_CONFIG_PREFIX + provider);
    if (!raw) return null;
    const config = JSON.parse(raw) as SynapseConfig;
    return unsealConfig(config);
  } catch {
    return null;
  }
}

export async function saveProviderConfig(config: SynapseConfig): Promise<void> {
  const sealed = await sealConfig(config);
  localStorage.setItem(
    PROVIDER_CONFIG_PREFIX + config.provider,
    JSON.stringify(sealed),
  );
}

/**
 * Re-seal any provider config whose apiKey is still plaintext (legacy).
 * Called once at startup after initSealKey().
 */
export async function migrateLegacyConfigs(): Promise<void> {
  // Global config
  const globalRaw = localStorage.getItem(GLOBAL_CONFIG_KEY);
  if (globalRaw) {
    try {
      const cfg = JSON.parse(globalRaw) as SynapseConfig;
      if (cfg.apiKey && !isSealed(cfg.apiKey)) {
        const sealed = await sealConfig(cfg);
        localStorage.setItem(GLOBAL_CONFIG_KEY, JSON.stringify(sealed));
      }
    } catch { /* ignore corrupt */ }
  }

  // Per-provider configs
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(PROVIDER_CONFIG_PREFIX)) continue;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const cfg = JSON.parse(raw) as SynapseConfig;
      if (cfg.apiKey && !isSealed(cfg.apiKey)) {
        const sealed = await sealConfig(cfg);
        localStorage.setItem(key, JSON.stringify(sealed));
      }
    } catch { /* ignore corrupt */ }
  }
}

export async function getDossierSynapseOverride(
  dossierId: string,
): Promise<SynapseConfig | null> {
  // Try by dossierId index first (migrated records), then fall back to PK (legacy)
  let entry = await neuroneDb.synapseOverrides.where('dossierId').equals(dossierId).first();
  if (!entry) {
    entry = await neuroneDb.synapseOverrides.get(dossierId);
  }
  return entry?.config ?? null;
}

export async function saveDossierSynapseOverride(
  dossierId: string,
  config: SynapseConfig | null,
): Promise<void> {
  if (config) {
    // Use dossierId as both PK (investigationId) and indexed field
    await neuroneDb.synapseOverrides.put({ investigationId: dossierId, dossierId, config } as any);
  } else {
    // Delete by PK
    await neuroneDb.synapseOverrides.delete(dossierId);
    // Also try to delete by dossierId index (migrated records where PK differs)
    await neuroneDb.synapseOverrides.where('dossierId').equals(dossierId).delete();
  }
}

// ─── Extraction CRUD ────────────────────────────────────────

export async function listExtractions(
  dossierId: string,
): Promise<ExtractionResult[]> {
  return neuroneDb.extractions
    .where('dossierId')
    .equals(dossierId)
    .reverse()
    .sortBy('createdAt');
}

export async function getExtraction(
  id: string,
): Promise<ExtractionResult | undefined> {
  return neuroneDb.extractions.get(id);
}

export async function saveExtraction(
  extraction: ExtractionResult,
): Promise<void> {
  await neuroneDb.extractions.put(extraction);
}

export async function deleteExtraction(id: string): Promise<void> {
  await neuroneDb.extractions.delete(id);
}

export async function deleteAllExtractions(
  dossierId: string,
): Promise<void> {
  await neuroneDb.extractions
    .where('dossierId')
    .equals(dossierId)
    .delete();
}

// ─── Impulse CRUD ──────────────────────────────────────────

export async function listImpulses(dossierId: string): Promise<Impulse[]> {
  return neuroneDb.impulses
    .where('dossierId')
    .equals(dossierId)
    .reverse()
    .sortBy('createdAt');
}

export async function saveImpulses(impulses: Impulse[]): Promise<void> {
  await neuroneDb.impulses.bulkPut(impulses);
}

export async function dismissImpulse(id: string): Promise<void> {
  await neuroneDb.impulses.update(id, { dismissed: true });
}

export async function deleteAllImpulses(dossierId: string): Promise<void> {
  await neuroneDb.impulses
    .where('dossierId')
    .equals(dossierId)
    .delete();
}

// ─── Cross-Analysis CRUD ──────────────────────────────────

export async function listCrossAnalyses(): Promise<CrossAnalysisResult[]> {
  return neuroneDb.crossAnalyses
    .reverse()
    .sortBy('createdAt');
}

export async function getCrossAnalysis(
  id: string,
): Promise<CrossAnalysisResult | undefined> {
  return neuroneDb.crossAnalyses.get(id);
}

export async function saveCrossAnalysis(
  result: CrossAnalysisResult,
): Promise<void> {
  await neuroneDb.crossAnalyses.put(result);
}

export async function deleteCrossAnalysis(id: string): Promise<void> {
  await neuroneDb.crossAnalyses.delete(id);
}

// ─── Coherence Report CRUD ────────────────────────────────

export async function getLatestCoherenceReport(
  dossierId: string,
): Promise<CoherenceReport | undefined> {
  const reports = await neuroneDb.coherenceReports
    .where('dossierId')
    .equals(dossierId)
    .reverse()
    .sortBy('analyzedAt');
  return reports[0];
}

export async function saveCoherenceReport(
  report: CoherenceReport,
): Promise<void> {
  await neuroneDb.coherenceReports.put(report);
}

export async function dismissCoherenceAnomalyDb(
  reportId: string,
  anomalyId: string,
): Promise<void> {
  const report = await neuroneDb.coherenceReports.get(reportId);
  if (!report) return;
  const updated = {
    ...report,
    anomalies: report.anomalies.map((a) =>
      a.id === anomalyId ? { ...a, dismissedAt: new Date() } : a,
    ),
  };
  await neuroneDb.coherenceReports.put(updated);
}

export async function deleteAllCoherenceReports(
  dossierId: string,
): Promise<void> {
  await neuroneDb.coherenceReports
    .where('dossierId')
    .equals(dossierId)
    .delete();
}

// ─── ZN encryption middleware ────────────────────────────

const NEURONE_ENCRYPTED_TABLES = [
  'conversations',
  'extractions',
  'impulses',
  'crossAnalyses',
  'coherenceReports',
  'documentRefs',
  // 'synapseOverrides' exclu : apiKey déjà protégé par seal/unseal
] as const;

/**
 * Branche le middleware de chiffrement de ZN sur la base OneNeurone.
 * À appeler après neuroneDb.open(), si hostAPI.encryption est disponible.
 * Retourne une fonction de nettoyage (unsubscribe).
 */
export function initNeuroneDbEncryption(api: EncryptionPluginAPI): () => void {
  let middlewareInstalled = false;

  const unlistenReady = api.onReady(() => {
    const enabled = api.isEnabled();
    if (!middlewareInstalled) {
      api.applyToDatabase(neuroneDb, [...NEURONE_ENCRYPTED_TABLES]);
      if (enabled) {
        middlewareInstalled = true;
      }
    }
    if (enabled) {
      const migrate = async () => {
        for (const tableName of NEURONE_ENCRYPTED_TABLES) {
          const table = (neuroneDb as any)[tableName];
          const records = await table.toArray();
          if (records.length > 0) await table.bulkPut(records);
        }
      };
      migrate().catch((err) => console.warn('[OneNeurone] encryption migration error', err));
    }
  });

  // Désactivation du chiffrement : ZN await ce callback avant window.location.reload().
  // ZN passe une fonction decryptRecord qui déchiffre via la DEK courante.
  // On lit via raw IDB (données chiffrées), on déchiffre, on réécrit en clair.
  const unlistenBeforeDisable = api.onBeforeDisable(async (decryptRecord) => {
    // Fermer Dexie d'abord pour libérer la connexion IDB
    neuroneDb.close({ disableAutoOpen: true });

    const tableNames = [...NEURONE_ENCRYPTED_TABLES];

    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('oneneurone');
      req.onsuccess = () => {
        const idb = req.result;

        // Phase 1 : lire toutes les tables en une transaction readonly
        const readTx = idb.transaction(tableNames, 'readonly');
        const allData: Record<string, unknown[]> = {};

        for (const tableName of tableNames) {
          const store = readTx.objectStore(tableName);
          const getAllReq = store.getAll();
          getAllReq.onsuccess = () => {
            allData[tableName] = (getAllReq.result as unknown[]).map(decryptRecord);
          };
        }

        readTx.oncomplete = () => {
          // Phase 2 : réécrire les données déchiffrées
          const writableNames = tableNames.filter((t) => (allData[t]?.length ?? 0) > 0);
          if (writableNames.length === 0) { idb.close(); resolve(); return; }

          const writeTx = idb.transaction(writableNames, 'readwrite');
          for (const tableName of writableNames) {
            const store = writeTx.objectStore(tableName);
            for (const record of allData[tableName]) {
              store.put(record);
            }
          }
          writeTx.oncomplete = () => { idb.close(); resolve(); };
          writeTx.onerror = () => { idb.close(); reject(writeTx.error); };
        };

        readTx.onerror = () => { idb.close(); reject(readTx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  });

  const unlistenLock = api.onLock(() => {
    // Verrouillage de session — fermer la connexion pour bloquer les accès.
    // Le middleware reste installé (DEK stable dans sa closure) : pas besoin
    // de le réinstaller au re-unlock, ce qui évite un double-stack.
    neuroneDb.close({ disableAutoOpen: false });
  });

  return () => {
    unlistenReady();
    unlistenBeforeDisable();
    unlistenLock();
  };
}

// ─── Full data purge ──────────────────────────────────────

const NEURONE_LS_PREFIXES = [
  'oneneurone:',
  'oneneurone-',
  'neurone:',
];

/**
 * Erase ALL OneNeurone data: Dexie tables + localStorage entries.
 * Does NOT reset the Zustand store — caller must do that separately
 * (store reset triggers re-render, better handled at component level).
 */
export async function purgeAllData(): Promise<void> {
  // 1. Clear all Dexie tables
  await Promise.all([
    neuroneDb.conversations.clear(),
    neuroneDb.synapseOverrides.clear(),
    neuroneDb.extractions.clear(),
    neuroneDb.impulses.clear(),
    neuroneDb.crossAnalyses.clear(),
    neuroneDb.coherenceReports.clear(),
    neuroneDb.reportTemplates.clear(),
    neuroneDb.dialoguePrefs.clear(),
    neuroneDb.documentRefs.clear(),
  ]);

  // 2. Remove all localStorage keys belonging to OneNeurone
  const keysToRemove: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && NEURONE_LS_PREFIXES.some((p) => key.startsWith(p))) {
      keysToRemove.push(key);
    }
  }
  for (const key of keysToRemove) {
    localStorage.removeItem(key);
  }

  // 3. Destroy the crypto seal key (IDB keyring)
  await destroySealKey();
}

// ─── Custom report templates ─────────────────────────────────

export async function listReportTemplates(): Promise<CustomReportTemplate[]> {
  return neuroneDb.reportTemplates.orderBy('updatedAt').reverse().toArray();
}

export async function saveReportTemplate(template: CustomReportTemplate): Promise<void> {
  await neuroneDb.reportTemplates.put(template);
}

export async function deleteReportTemplate(id: string): Promise<void> {
  await neuroneDb.reportTemplates.delete(id);
}

// ─── Per-dossier dialogue instructions ───────────────────────

export async function getDialoguePrefs(dossierId: string): Promise<DialoguePrefs | undefined> {
  return neuroneDb.dialoguePrefs.get(dossierId);
}

/** Saves the fields given, keeping the others; the row goes once both instructions are empty. */
export async function saveDialoguePrefs(prefs: Partial<DialoguePrefs> & { dossierId: string }): Promise<void> {
  const before = await neuroneDb.dialoguePrefs.get(prefs.dossierId);
  const next: DialoguePrefs = {
    instructions: '',
    ...before,
    ...prefs,
    updatedAt: new Date(),
  };
  if (next.instructions.trim() === '' && !next.reportInstructions?.trim()) {
    await neuroneDb.dialoguePrefs.delete(prefs.dossierId);
  } else {
    await neuroneDb.dialoguePrefs.put(next);
  }
}

// ─── Document references ─────────────────────────────────────

/** References of the given documents in a dossier, by source key. */
export async function getDocumentRefs(dossierId: string, sourceKeys: string[]): Promise<Map<string, string>> {
  const rows = await neuroneDb.documentRefs.bulkGet(sourceKeys.map((k) => [dossierId, k] as [string, string]));
  const refs = new Map<string, string>();
  for (const row of rows) if (row?.reference) refs.set(row.sourceKey, row.reference);
  return refs;
}

/** Saves a document's reference; an empty reference removes it. Returns the stored value. */
export async function saveDocumentRef(dossierId: string, sourceKey: string, reference: string): Promise<string> {
  const value = cleanReference(reference);
  if (value) await neuroneDb.documentRefs.put({ dossierId, sourceKey, reference: value, updatedAt: new Date() });
  else await neuroneDb.documentRefs.delete([dossierId, sourceKey]);
  return value;
}
