// ─── Neurone Store ──────────────────────────────────────────
//
// Single Zustand store for all OneNeurone state.
// Reads ZN stores (dossierStore, selectionStore, insightsStore).
// Never writes to ZN stores (except acceptExtraction in Phase 2+).

import { create } from 'zustand';
import type {
  NeuroneMode,
  SynapseStatus,
  SynapseConfig,
  CortexTab,
  ConversationMessage,
  NeuroneConversation,
  ExtractedEntity,
  ExtractedRelationship,
  ExtractedEvent,
  ExtractionSource,
  ExtractionPhase,
  CustomReportTemplate,
  GeneratedSection,
  VerificationWarning,
  Impulse,
  CoherenceReport,
  CoherencePhase,
  SanitizationMode,
  ResponseLength,
  TransformersLoadingStatus,
  GLiNERStatus,
  GLiNERConfig,
} from '../types/neurone.ts';
import { transformersAdapter } from '../services/transformersAdapter.ts';
import { glinerAdapter } from '../services/glinerAdapter.ts';
import { GLINER_DEFAULTS } from '../services/glinerService.ts';
import {
  loadGlobalSynapseConfig,
  saveGlobalSynapseConfig,
  getDossierSynapseOverride,
  saveDossierSynapseOverride,
  listConversations,
  getConversation,
  saveConversation,
  deleteConversation as deleteConversationDb,
  listImpulses,
  dismissImpulse as dismissImpulseDb,
  getLatestCoherenceReport,
  saveCoherenceReport as saveCoherenceReportDb,
  dismissCoherenceAnomalyDb,
  migrateLegacyConfigs,
  listReportTemplates,
  saveReportTemplate as saveReportTemplateDb,
  deleteReportTemplate as deleteReportTemplateDb,
  getDialoguePrefs,
  saveDialoguePrefs,
  clearToolLogs as clearToolLogsInDb,
  withoutToolLog,
} from '../db/neuroneDb.ts';
import { initSealKey } from '../services/cryptoService.ts';
import { getHostAPI } from '../hostAPI.ts';
import type { ContextTrim } from '../services/contextBuilderService.ts';
import { PROVIDERS_LOCKED, toLockedConfig } from '../edition.ts';

export type ContextTrimFeature = 'analysis' | 'report' | 'dialogue';

/** Summary for conversation list (avoids loading full messages). */
export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: Date;
}

interface NeuroneState {
  // ─── Mode ───────────────────────────────────────────────
  mode: NeuroneMode;
  setMode: (mode: NeuroneMode) => void;

  // ─── Synapse (LLM backend) ──────────────────────────────
  globalSynapseConfig: SynapseConfig | null;
  dossierSynapseOverride: SynapseConfig | null;
  synapseConfig: SynapseConfig | null; // effective = override ?? global
  setGlobalSynapseConfig: (config: SynapseConfig | null) => void;
  hydrateSynapseConfig: () => Promise<void>;
  setDossierSynapseOverride: (dossierId: string, config: SynapseConfig | null) => void;
  loadDossierOverride: (dossierId: string) => Promise<void>;
  clearDossierOverride: () => void;
  synapseStatus: SynapseStatus;
  setSynapseStatus: (status: SynapseStatus) => void;

  // ─── Cortex tab ───────────────────────────────────────
  cortexTab: CortexTab;
  setCortexTab: (tab: CortexTab) => void;

  // ─── Conversations ────────────────────────────────────────
  currentConversationId: string | null;
  conversationList: ConversationSummary[];
  messages: ConversationMessage[];
  setMessages: (messages: ConversationMessage[]) => void;
  addMessage: (message: ConversationMessage) => void;
  clearMessages: () => void;
  loadConversations: (dossierId: string) => Promise<void>;
  selectConversation: (id: string) => Promise<void>;
  newConversation: (dossierId: string) => void;
  removeConversation: (id: string, dossierId: string) => Promise<void>;
  saveCurrentConversation: (dossierId: string) => Promise<void>;

  // ─── Streaming ──────────────────────────────────────────
  isStreaming: boolean;
  setIsStreaming: (streaming: boolean) => void;
  streamingContent: string;
  appendStreamingContent: (chunk: string) => void;
  clearStreamingContent: () => void;

  // ─── Pending context action (from context menu / impulses) ─
  pendingPrompt: string | null;
  setPendingPrompt: (prompt: string | null) => void;
  pendingDeductionContext: string | null;
  setPendingDeductionContext: (ctx: string | null) => void;

  // ─── UI options ────────────────────────────────────────
  showSynapseConfig: boolean;
  setShowSynapseConfig: (show: boolean) => void;
  entityLinksEnabled: boolean;
  setEntityLinksEnabled: (enabled: boolean) => void;
  toggleEntityLinks: () => void;
  cloudPreviewEnabled: boolean;
  setCloudPreviewEnabled: (enabled: boolean) => void;
  sanitizationEnabled: boolean;
  setSanitizationEnabled: (enabled: boolean) => void;
  sanitizationMode: SanitizationMode;
  setSanitizationMode: (mode: SanitizationMode) => void;
  hypothesisMode: boolean;
  setHypothesisMode: (enabled: boolean) => void;
  responseLength: ResponseLength;
  /** Target length of generated reports */
  reportLength: ResponseLength;
  setResponseLength: (length: ResponseLength) => void;
  setReportLength: (length: ResponseLength) => void;
  extractionCreateLink: boolean;
  setExtractionCreateLink: (enabled: boolean) => void;
  /** Large dossiers: show under each answer the tool calls and what they sent to the model */
  toolLogVisible: boolean;
  setToolLogVisible: (visible: boolean) => void;
  /** Erase the tool logs of every conversation (answers kept); returns how many were erased */
  clearToolLogs: () => Promise<number>;
  extractionLabelSource: boolean;
  setExtractionLabelSource: (enabled: boolean) => void;
  /** Extracted entity type → ZN tag name, set by the analyst (overrides automatic resolution). */
  typeTagMappings: Record<string, string>;
  setTypeTagMapping: (term: string, tag: string) => void;
  removeTypeTagMapping: (term: string) => void;

  // ─── Extraction ──────────────────────────────────────────
  extractionSource: ExtractionSource | null;
  /** Dossier the extraction source was set in: kept when the Cortex panel mounts in that dossier. */
  extractionDossierId: string | null;
  extractionResults: ExtractedEntity[] | null;
  extractionRelationships: ExtractedRelationship[] | null;
  extractionEvents: ExtractedEvent[] | null;
  extractionDocumentType: string | null;
  extractionLoading: boolean;
  extractionPhase: ExtractionPhase;
  setExtractionSource: (source: ExtractionSource | null) => void;
  setExtractionResults: (entities: ExtractedEntity[], rels: ExtractedRelationship[], events: ExtractedEvent[], documentType?: string) => void;
  updateEntityStatus: (entityId: string, status: ExtractedEntity['status'], matchedElementId?: string) => void;
  setExtractionLoading: (loading: boolean) => void;
  setExtractionPhase: (phase: ExtractionPhase) => void;
  clearExtraction: () => void;
  /** New source while entities of the current results are still pending: waits for the user's confirmation. */
  pendingExtractionSource: ExtractionSource | null;
  /** Starts an extraction on `source`, after confirmation if pending entities would be lost. */
  requestExtractionSource: (source: ExtractionSource) => void;
  confirmExtractionSource: () => void;
  cancelExtractionSource: () => void;

  // ─── Impulses ────────────────────────────────────────────
  impulses: Impulse[];
  impulseLoading: boolean;
  setImpulses: (impulses: Impulse[]) => void;
  addImpulses: (impulses: Impulse[]) => void;
  dismissImpulse: (id: string) => void;
  setImpulseLoading: (loading: boolean) => void;
  clearImpulses: () => void;
  loadImpulses: (dossierId: string) => Promise<void>;

  // ─── Coherence ──────────────────────────────────────────────
  coherenceReport: CoherenceReport | null;
  coherenceLoading: boolean;
  coherencePhase: CoherencePhase;
  coherenceDetail: string;
  setCoherenceReport: (report: CoherenceReport | null) => void;
  setCoherenceLoading: (loading: boolean) => void;
  setCoherencePhase: (phase: CoherencePhase) => void;
  setCoherenceDetail: (detail: string) => void;
  dismissCoherenceAnomaly: (anomalyId: string) => void;
  clearCoherence: () => void;
  loadCoherenceReport: (dossierId: string) => Promise<void>;

  // ─── About modal ────────────────────────────────────────────
  showAbout: boolean;
  setShowAbout: (show: boolean) => void;

  // ─── Privacy modal ────────────────────────────────────────────
  showPrivacy: boolean;
  setShowPrivacy: (show: boolean) => void;

  // ─── In-browser LLM (WebLLM / MLC) ────────────────────────
  transformersStatus: TransformersLoadingStatus;
  transformersProgress: number;
  transformersProgressText: string;
  transformersDevice: string | null;
  setTransformersStatus: (status: TransformersLoadingStatus) => void;
  setTransformersProgress: (progress: number, text?: string) => void;
  setTransformersDevice: (device: string | null) => void;

  // ─── GLiNER (local ONNX NER) ───────────────────────────────
  glinerStatus: GLiNERStatus;
  glinerProgress: number;
  glinerConfig: GLiNERConfig;
  setGLiNERStatus: (status: GLiNERStatus) => void;
  setGLiNERProgress: (progress: number) => void;
  setGLiNERConfig: (config: Partial<GLiNERConfig>) => void;

  // ─── Cross-analysis ────────────────────────────────────────
  crossAnalysisOpen: boolean;
  setCrossAnalysisOpen: (open: boolean) => void;

  // ─── Data reset ────────────────────────────────────────────
  resetToDefaults: () => void;

  // ─── Report generation ────────────────────────────────────
  /** Display label of the register or custom template being generated. */
  reportLabel: string | null;
  reportGenerating: boolean;
  reportStreamingContent: string;
  reportGeneratedSections: GeneratedSection[] | null;
  /** Why the last generation failed (provider error), null otherwise */
  reportError: string | null;
  /** Elements left out of the last request of each feature to fit the model window */
  contextTrims: Record<ContextTrimFeature, ContextTrim | null>;
  setContextTrim: (feature: ContextTrimFeature, trim: ContextTrim | null) => void;
  reportVerificationWarnings: VerificationWarning[] | null;
  reportVerifying: boolean;
  setReportLabel: (label: string | null) => void;
  setReportGenerating: (generating: boolean) => void;
  appendReportStreamingContent: (chunk: string) => void;
  clearReportStreamingContent: () => void;
  setReportGeneratedSections: (sections: GeneratedSection[] | null) => void;
  setReportError: (error: string | null) => void;
  setReportVerificationWarnings: (warnings: VerificationWarning[] | null) => void;
  setReportVerifying: (verifying: boolean) => void;
  clearReportGeneration: () => void;

  // ─── Custom report templates ───────────────────────────────
  reportTemplates: CustomReportTemplate[];
  loadReportTemplates: () => Promise<void>;
  saveReportTemplate: (template: CustomReportTemplate) => Promise<void>;
  removeReportTemplate: (id: string) => Promise<void>;

  // ─── Dialogue instructions (per dossier, persistent) ───────
  dialogueInstructions: string;
  loadDialogueInstructions: (dossierId: string) => Promise<void>;
  saveDialogueInstructions: (dossierId: string, instructions: string) => Promise<void>;
}

function loadTypeTagMappings(): Record<string, string> {
  try {
    const parsed = JSON.parse(localStorage.getItem('neurone:typeTagMappings') ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function titleFromMessages(messages: ConversationMessage[]): string {
  const first = messages.find((m) => m.role === 'user');
  if (!first) return 'Nouvelle conversation';
  const text = first.content.trim();
  return text.length > 50 ? text.slice(0, 50) + '...' : text;
}

export const useNeuroneStore = create<NeuroneState>((set, get) => ({
  // Mode — persisted in localStorage
  mode: (localStorage.getItem('neurone:mode') as NeuroneMode) ?? 'zero',
  setMode: (mode) => {
    localStorage.setItem('neurone:mode', mode);
    set({ mode });
  },

  // Synapse — global config hydrated async after initSealKey
  globalSynapseConfig: null,
  dossierSynapseOverride: null,
  synapseConfig: null,
  hydrateSynapseConfig: async () => {
    await initSealKey();
    await migrateLegacyConfigs();
    const saved = await loadGlobalSynapseConfig();
    // Locked build: the host's provider, always; the user's key and model are kept
    const config = PROVIDERS_LOCKED ? toLockedConfig(saved) : saved;
    set({
      globalSynapseConfig: config,
      synapseConfig: PROVIDERS_LOCKED ? config : (get().dossierSynapseOverride ?? config),
    });
  },
  setGlobalSynapseConfig: (input) => {
    const config = PROVIDERS_LOCKED ? toLockedConfig(input) : input;
    void saveGlobalSynapseConfig(config);
    set((s) => ({
      globalSynapseConfig: config,
      synapseConfig: s.dossierSynapseOverride ?? config,
    }));

    // Wire WebLLM adapter callbacks when provider is transformersjs
    transformersAdapter.removeCallbacks();
    if (config?.provider === 'transformersjs') {
      transformersAdapter.onProgress((evt) => {
        const { setTransformersProgress } = get();
        setTransformersProgress(evt.progress, evt.text);
      });
      transformersAdapter.onStatus((status, error) => {
        const { setTransformersStatus, setTransformersDevice } = get();
        setTransformersStatus(status);
        if (status === 'ready') {
          setTransformersDevice(transformersAdapter.getDevice());
        }
        if (status === 'error' && error) {
          console.error('[OneNeurone] WebLLM error:', error);
        }
      });
    }
  },
  setDossierSynapseOverride: (dossierId, config) => {
    if (PROVIDERS_LOCKED) return; // one provider for every dossier
    void saveDossierSynapseOverride(dossierId, config);
    set((s) => ({
      dossierSynapseOverride: config,
      synapseConfig: config ?? s.globalSynapseConfig,
    }));
  },
  loadDossierOverride: async (dossierId) => {
    // A saved per-dossier override could point elsewhere: never in a locked build
    if (PROVIDERS_LOCKED) return;
    const override = await getDossierSynapseOverride(dossierId);
    set((s) => ({
      dossierSynapseOverride: override,
      synapseConfig: override ?? s.globalSynapseConfig,
    }));
  },
  clearDossierOverride: () =>
    set((s) => ({
      dossierSynapseOverride: null,
      synapseConfig: s.globalSynapseConfig,
    })),
  synapseStatus: 'disconnected',
  setSynapseStatus: (synapseStatus) => set({ synapseStatus }),

  // Cortex tab
  cortexTab: 'dialogue',
  setCortexTab: (cortexTab) => set({ cortexTab }),

  // Conversations
  currentConversationId: null,
  conversationList: [],
  messages: [],
  setMessages: (messages) => set({ messages }),
  addMessage: (message) =>
    set((s) => ({ messages: [...s.messages, message] })),
  clearMessages: () => set({ messages: [] }),

  loadConversations: async (dossierId) => {
    const convs = await listConversations(dossierId);
    const summaries: ConversationSummary[] = convs.map((c) => ({
      id: c.id,
      title: c.title || titleFromMessages(c.messages),
      updatedAt: c.updatedAt,
    }));
    set({ conversationList: summaries });

    // Auto-select most recent, or start fresh
    if (convs.length > 0) {
      const latest = convs[0];
      set({
        currentConversationId: latest.id,
        messages: latest.messages,
      });
    } else {
      set({ currentConversationId: null, messages: [] });
    }
  },

  selectConversation: async (id) => {
    const conv = await getConversation(id);
    if (conv) {
      set({
        currentConversationId: conv.id,
        messages: conv.messages,
      });
    }
  },

  newConversation: (dossierId) => {
    const { currentConversationId, messages } = get();
    if (currentConversationId && messages.length > 0) {
      // Capture before clearing — save async with captured values
      const id = currentConversationId;
      const msgs = [...messages];
      const title = titleFromMessages(msgs);
      void getConversation(id).then((existing) => {
        const conv: NeuroneConversation = {
          id,
          dossierId,
          title,
          messages: msgs,
          createdAt: existing?.createdAt ?? new Date(),
          updatedAt: new Date(),
        };
        void saveConversation(conv).then(() => {
          // Refresh list after save
          void listConversations(dossierId).then((convs) => {
            set({
              conversationList: convs.map((c) => ({
                id: c.id,
                title: c.title || titleFromMessages(c.messages),
                updatedAt: c.updatedAt,
              })),
            });
          });
        });
      });
    }
    set({ currentConversationId: null, messages: [] });
  },

  removeConversation: async (id, dossierId) => {
    await deleteConversationDb(id);
    // Rafraîchir uniquement la liste — ne pas auto-sélectionner via loadConversations
    // pour éviter que le changement de messages déclenche un auto-save qui recrée la conversation.
    const convs = await listConversations(dossierId);
    set({
      conversationList: convs.map((c) => ({
        id: c.id,
        title: c.title || titleFromMessages(c.messages),
        updatedAt: c.updatedAt,
      })),
    });
    // Si la conversation supprimée était la courante, basculer sur la plus récente ou vider
    if (get().currentConversationId === id) {
      if (convs.length > 0) {
        set({ currentConversationId: convs[0].id, messages: convs[0].messages });
      } else {
        set({ currentConversationId: null, messages: [] });
      }
    }
  },

  saveCurrentConversation: async (dossierId) => {
    const { currentConversationId, messages } = get();
    if (messages.length === 0) return;

    const id = currentConversationId ?? getHostAPI().generateUUID();
    const existing = currentConversationId
      ? await getConversation(currentConversationId)
      : undefined;

    const title = titleFromMessages(messages);
    const conv: NeuroneConversation = {
      id,
      dossierId,
      title,
      messages,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: new Date(),
    };
    await saveConversation(conv);

    set({ currentConversationId: id });
    const convs = await listConversations(dossierId);
    set({
      conversationList: convs.map((c) => ({
        id: c.id,
        title: c.title || titleFromMessages(c.messages),
        updatedAt: c.updatedAt,
      })),
    });
  },

  // Streaming
  isStreaming: false,
  setIsStreaming: (isStreaming) => set({ isStreaming }),
  streamingContent: '',
  appendStreamingContent: (chunk) =>
    set((s) => ({ streamingContent: s.streamingContent + chunk })),
  clearStreamingContent: () => set({ streamingContent: '' }),

  // Pending prompt + deduction context (hidden LLM instructions from impulses)
  pendingPrompt: null,
  setPendingPrompt: (pendingPrompt) => set({ pendingPrompt }),
  pendingDeductionContext: null,
  setPendingDeductionContext: (pendingDeductionContext) => set({ pendingDeductionContext }),

  // UI options
  showSynapseConfig: false,
  setShowSynapseConfig: (showSynapseConfig) => set({ showSynapseConfig }),
  entityLinksEnabled: true,
  setEntityLinksEnabled: (entityLinksEnabled) => set({ entityLinksEnabled }),
  toggleEntityLinks: () => set((s) => ({ entityLinksEnabled: !s.entityLinksEnabled })),
  cloudPreviewEnabled: localStorage.getItem('neurone:cloudPreview') !== 'false',
  setCloudPreviewEnabled: (enabled) => {
    localStorage.setItem('neurone:cloudPreview', String(enabled));
    set({ cloudPreviewEnabled: enabled });
  },
  sanitizationEnabled: localStorage.getItem('neurone:sanitization') !== 'false',
  setSanitizationEnabled: (enabled) => {
    localStorage.setItem('neurone:sanitization', String(enabled));
    set({ sanitizationEnabled: enabled });
  },
  sanitizationMode: (localStorage.getItem('neurone:sanitizationMode') as SanitizationMode) ?? 'pseudonymize',
  setSanitizationMode: (mode) => {
    localStorage.setItem('neurone:sanitizationMode', mode);
    set({ sanitizationMode: mode });
  },
  hypothesisMode: localStorage.getItem('neurone:hypothesisMode') === 'true',
  setHypothesisMode: (enabled) => {
    localStorage.setItem('neurone:hypothesisMode', String(enabled));
    set({ hypothesisMode: enabled });
  },
  reportLength: (localStorage.getItem('neurone:reportLength') as ResponseLength) ?? 'standard',
  setReportLength: (length) => {
    localStorage.setItem('neurone:reportLength', length);
    set({ reportLength: length });
  },
  responseLength: (localStorage.getItem('neurone:responseLength') as ResponseLength) ?? 'short',
  setResponseLength: (length) => {
    localStorage.setItem('neurone:responseLength', length);
    set({ responseLength: length });
  },
  toolLogVisible: localStorage.getItem('neurone:toolLog') === 'true',
  setToolLogVisible: (visible) => {
    localStorage.setItem('neurone:toolLog', String(visible));
    set({ toolLogVisible: visible });
  },
  clearToolLogs: async () => {
    // The open conversation first, so a later save does not write the logs back
    let open = 0;
    const messages = get().messages.map((m) => {
      const cleaned = withoutToolLog(m);
      if (cleaned !== m) open++;
      return cleaned;
    });
    if (open > 0) set({ messages });
    const saved = await clearToolLogsInDb();
    return Math.max(open, saved);
  },
  // Cumulable: les deux peuvent etre actifs en meme temps (lien graphe + label texte)
  extractionCreateLink: localStorage.getItem('neurone:extractionCreateLink') !== 'false',
  setExtractionCreateLink: (enabled) => {
    localStorage.setItem('neurone:extractionCreateLink', String(enabled));
    set({ extractionCreateLink: enabled });
  },
  extractionLabelSource: localStorage.getItem('neurone:extractionLabelSource') !== 'false',
  setExtractionLabelSource: (enabled) => {
    localStorage.setItem('neurone:extractionLabelSource', String(enabled));
    set({ extractionLabelSource: enabled });
  },
  typeTagMappings: loadTypeTagMappings(),
  setTypeTagMapping: (term, tag) => {
    const key = term.trim();
    if (!key) return;
    const next = { ...get().typeTagMappings, [key]: tag };
    localStorage.setItem('neurone:typeTagMappings', JSON.stringify(next));
    set({ typeTagMappings: next });
  },
  removeTypeTagMapping: (term) => {
    const next = { ...get().typeTagMappings };
    delete next[term];
    localStorage.setItem('neurone:typeTagMappings', JSON.stringify(next));
    set({ typeTagMappings: next });
  },

  // Extraction
  extractionSource: null,
  extractionDossierId: null,
  extractionResults: null,
  extractionRelationships: null,
  extractionEvents: null,
  extractionDocumentType: null,
  extractionLoading: false,
  extractionPhase: 'idle',
  setExtractionSource: (extractionSource) => set({
    extractionSource,
    extractionDossierId: extractionSource ? (getHostAPI().stores.useDossierStore.getState().currentDossier?.id ?? null) : null,
  }),
  setExtractionResults: (entities, rels, events, documentType) => set({
    extractionResults: entities,
    extractionRelationships: rels,
    extractionEvents: events,
    extractionDocumentType: documentType ?? null,
    extractionLoading: false,
    extractionPhase: 'idle',
  }),
  updateEntityStatus: (entityId, status, matchedElementId) => set((s) => ({
    extractionResults: s.extractionResults?.map((e) =>
      e.id === entityId
        ? { ...e, status, ...(matchedElementId && { matchedElementId }) }
        : e
    ) ?? null,
  })),
  setExtractionLoading: (extractionLoading) => set({ extractionLoading }),
  setExtractionPhase: (extractionPhase) => set({ extractionPhase }),
  pendingExtractionSource: null,
  requestExtractionSource: (source) => {
    const pending = get().extractionResults?.filter((e) => e.status === 'pending').length ?? 0;
    if (pending > 0) {
      set({ pendingExtractionSource: source });
      return;
    }
    get().clearExtraction();
    get().setExtractionSource(source);
  },
  confirmExtractionSource: () => {
    const source = get().pendingExtractionSource;
    set({ pendingExtractionSource: null });
    if (!source) return;
    get().clearExtraction();
    get().setExtractionSource(source);
  },
  cancelExtractionSource: () => set({ pendingExtractionSource: null }),
  clearExtraction: () => set({
    extractionSource: null,
  extractionDossierId: null,
    extractionResults: null,
    extractionRelationships: null,
    extractionEvents: null,
    extractionDocumentType: null,
    extractionLoading: false,
    extractionPhase: 'idle',
  }),

  // Impulses
  impulses: [],
  impulseLoading: false,
  setImpulses: (impulses) => set({ impulses }),
  addImpulses: (newImpulses) =>
    set((s) => ({ impulses: [...s.impulses, ...newImpulses] })),
  dismissImpulse: (id) => {
    set((s) => ({
      impulses: s.impulses.map((imp) =>
        imp.id === id ? { ...imp, dismissed: true } : imp,
      ),
    }));
    void dismissImpulseDb(id);
  },
  setImpulseLoading: (impulseLoading) => set({ impulseLoading }),
  clearImpulses: () => set({ impulses: [], impulseLoading: false }),
  loadImpulses: async (dossierId) => {
    const stored = await listImpulses(dossierId);
    set({ impulses: stored });
  },

  // Coherence
  coherenceReport: null,
  coherenceLoading: false,
  coherencePhase: 'idle' as CoherencePhase,
  coherenceDetail: '',
  setCoherenceReport: (coherenceReport) => {
    set({ coherenceReport });
    if (coherenceReport) {
      void saveCoherenceReportDb(coherenceReport);
    }
  },
  setCoherenceLoading: (coherenceLoading) => set({ coherenceLoading }),
  setCoherencePhase: (coherencePhase) => set({ coherencePhase }),
  setCoherenceDetail: (coherenceDetail) => set({ coherenceDetail }),
  dismissCoherenceAnomaly: (anomalyId) => {
    const report = get().coherenceReport;
    if (!report) return;
    const updated = {
      ...report,
      anomalies: report.anomalies.map((a) =>
        a.id === anomalyId ? { ...a, dismissedAt: new Date() } : a,
      ),
    };
    set({ coherenceReport: updated });
    void dismissCoherenceAnomalyDb(report.id, anomalyId);
  },
  clearCoherence: () => set({
    coherenceReport: null,
    coherenceLoading: false,
    coherencePhase: 'idle' as CoherencePhase,
    coherenceDetail: '',
  }),
  loadCoherenceReport: async (dossierId) => {
    const report = await getLatestCoherenceReport(dossierId);
    set({ coherenceReport: report ?? null });
  },

  // About modal
  showAbout: false,
  setShowAbout: (showAbout) => set({ showAbout }),

  // Privacy modal
  showPrivacy: false,
  setShowPrivacy: (showPrivacy) => set({ showPrivacy }),

  // In-browser LLM (WebLLM / MLC)
  transformersStatus: 'idle' as TransformersLoadingStatus,
  transformersProgress: 0,
  transformersProgressText: '',
  transformersDevice: null,
  setTransformersStatus: (transformersStatus) => set({ transformersStatus }),
  setTransformersProgress: (transformersProgress, text) => set({
    transformersProgress,
    ...(text !== undefined && { transformersProgressText: text }),
  }),
  setTransformersDevice: (transformersDevice) => set({ transformersDevice }),

  // GLiNER (local ONNX NER)
  glinerStatus: 'idle' as GLiNERStatus,
  glinerProgress: 0,
  glinerConfig: { ...GLINER_DEFAULTS },
  setGLiNERStatus: (glinerStatus) => set({ glinerStatus }),
  setGLiNERProgress: (glinerProgress) => set({ glinerProgress }),
  setGLiNERConfig: (partial) => {
    const prev = get().glinerConfig;
    const next = { ...prev, ...partial };
    set({ glinerConfig: next });

    // Wire GLiNER adapter callbacks when enabled
    if (next.enabled && !prev.enabled) {
      glinerAdapter.removeCallbacks();
      glinerAdapter.onStatus((status, error) => {
        get().setGLiNERStatus(status);
        if (status === 'ready') set({ glinerProgress: 100 });
        if (status === 'error' && error) {
          console.error('[OneNeurone] GLiNER error:', error);
        }
      });
      glinerAdapter.onProgress((percent) => {
        get().setGLiNERProgress(percent);
      });
    }
    // Cleanup when disabled
    if (!next.enabled && prev.enabled) {
      glinerAdapter.terminate();
      set({ glinerStatus: 'idle' as GLiNERStatus });
    }
  },

  // Cross-analysis
  crossAnalysisOpen: false,
  setCrossAnalysisOpen: (crossAnalysisOpen) => set({ crossAnalysisOpen }),

  // Report generation
  reportLabel: null,
  reportGenerating: false,
  reportStreamingContent: '',
  reportGeneratedSections: null,
  reportError: null,
  reportVerificationWarnings: null,
  reportVerifying: false,
  contextTrims: { analysis: null, report: null, dialogue: null },
  setContextTrim: (feature, trim) =>
    set((s) => ({ contextTrims: { ...s.contextTrims, [feature]: trim } })),
  setReportLabel: (reportLabel) => set({ reportLabel }),
  setReportGenerating: (reportGenerating) => set({ reportGenerating }),
  appendReportStreamingContent: (chunk) =>
    set((s) => ({ reportStreamingContent: s.reportStreamingContent + chunk })),
  clearReportStreamingContent: () => set({ reportStreamingContent: '' }),
  setReportGeneratedSections: (reportGeneratedSections) => set({ reportGeneratedSections }),
  setReportError: (reportError) => set({ reportError }),
  setReportVerificationWarnings: (reportVerificationWarnings) => set({ reportVerificationWarnings }),
  setReportVerifying: (reportVerifying) => set({ reportVerifying }),
  clearReportGeneration: () => set({
    reportLabel: null,
    reportGenerating: false,
    reportStreamingContent: '',
    reportGeneratedSections: null,
    reportError: null,
    reportVerificationWarnings: null,
    reportVerifying: false,
  }),

  // Custom report templates
  reportTemplates: [],
  loadReportTemplates: async () => {
    const reportTemplates = await listReportTemplates();
    set({ reportTemplates });
  },
  saveReportTemplate: async (template) => {
    await saveReportTemplateDb(template);
    const reportTemplates = await listReportTemplates();
    set({ reportTemplates });
  },
  removeReportTemplate: async (id) => {
    await deleteReportTemplateDb(id);
    set((s) => ({ reportTemplates: s.reportTemplates.filter((t) => t.id !== id) }));
  },

  // Dialogue instructions (per dossier)
  dialogueInstructions: '',
  loadDialogueInstructions: async (dossierId) => {
    const prefs = await getDialoguePrefs(dossierId);
    set({ dialogueInstructions: prefs?.instructions ?? '' });
  },
  saveDialogueInstructions: async (dossierId, instructions) => {
    set({ dialogueInstructions: instructions });
    await saveDialoguePrefs({ dossierId, instructions, updatedAt: new Date() });
  },

  // Data reset — returns all data state to defaults (after purgeAllData)
  resetToDefaults: () => set({
    mode: 'zero',
    globalSynapseConfig: null,
    dossierSynapseOverride: null,
    synapseConfig: null,
    synapseStatus: 'disconnected',
    cortexTab: 'dialogue',
    currentConversationId: null,
    conversationList: [],
    messages: [],
    isStreaming: false,
    streamingContent: '',
    pendingPrompt: null,
    pendingDeductionContext: null,
    showSynapseConfig: false,
    entityLinksEnabled: true,
    cloudPreviewEnabled: true,
    sanitizationEnabled: true,
    sanitizationMode: 'pseudonymize' as SanitizationMode,
    hypothesisMode: false,
    responseLength: 'short' as ResponseLength,
    extractionCreateLink: true,
    extractionLabelSource: true,
    toolLogVisible: false,
    typeTagMappings: {},
    extractionSource: null,
  extractionDossierId: null,
    extractionResults: null,
    extractionRelationships: null,
    extractionEvents: null,
    extractionLoading: false,
    extractionPhase: 'idle',
    impulses: [],
    impulseLoading: false,
    coherenceReport: null,
    coherenceLoading: false,
    coherencePhase: 'idle' as CoherencePhase,
    coherenceDetail: '',
    showAbout: false,
    showPrivacy: false,
    transformersStatus: 'idle' as TransformersLoadingStatus,
    transformersProgress: 0,
    transformersProgressText: '',
    transformersDevice: null,
    glinerStatus: 'idle' as GLiNERStatus,
    glinerProgress: 0,
    glinerConfig: { ...GLINER_DEFAULTS },
    crossAnalysisOpen: false,
    reportLabel: null,
    reportGenerating: false,
    reportStreamingContent: '',
    reportGeneratedSections: null,
    reportError: null,
    reportVerificationWarnings: null,
    reportVerifying: false,
    reportTemplates: [],
    dialogueInstructions: '',
    contextTrims: { analysis: null, report: null, dialogue: null },
  }),
}));
