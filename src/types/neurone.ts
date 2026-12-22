import type { ElementId, DossierId } from 'zeroneurone-app/src/types/index.ts';

// ─── Neurone modes ──────────────────────────────────────────

export type NeuroneMode = 'zero' | 'one';
export type SynapseStatus = 'disconnected' | 'connecting' | 'connected' | 'error';
export type CortexTab = 'dialogue' | 'impulses' | 'extraction';
export type SynapseProvider = 'ollama' | 'lmstudio' | 'anthropic' | 'openai' | 'mistral' | 'custom' | 'transformersjs';
export type ContextFormat = 'text' | 'json' | 'browser';
export type SanitizationMode = 'pseudonymize' | 'redact';

/** Target length of dialogue answers (prompt-driven, never a hard token cap). */
export type ResponseLength = 'short' | 'standard' | 'detailed';

// ─── GLiNER (local ONNX NER) ─────────────────────────────

export type GLiNERStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface GLiNERSpan {
  text: string;
  label: string;
  score: number;
  start: number;
  end: number;
}

export interface GLiNERConfig {
  enabled: boolean;
  modelPath: string;      // URL to ONNX file
  tokenizerPath: string;  // HuggingFace repo ID
  wasmPaths?: string;     // URL prefix for onnxruntime-web WASM files (air-gap: point to local server)
  threshold: number;
}

// ─── In-browser LLM (WebLLM / MLC) ─────────────────────

export type TransformersLoadingStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface TransformersProgressEvent {
  progress: number;
  timeElapsed: number;
  text: string;
}

export interface SanitizeMap {
  forward: Map<string, string>;
  reverse: Map<string, string>;
  /** Mode the map was built under — needed when extending it later (e.g. with document-local PII) without re-threading the mode through every call site. */
  mode: SanitizationMode;
}

// ─── Synapse (LLM backend) ─────────────────────────────────

export type ReasoningEffort = 'low' | 'medium' | 'high';

export interface SynapseConfig {
  provider: SynapseProvider;
  endpoint: string;
  model: string;
  apiKey?: string;
  temperature?: number;
  maxTokens?: number;
  contextFormat: ContextFormat;
  /** Thinking effort (Anthropic `output_config.effort`, OpenAI `reasoning_effort`); unset = model default */
  reasoningEffort?: ReasoningEffort;
  /** Explicit local/remote qualification; unset = deduced from the address
   *  (see services/endpointLocality.ts) */
  endpointScope?: EndpointScope;
}

/** Where data sent to the model goes: this machine (or a network declared
 *  local), or elsewhere */
export type EndpointScope = 'local' | 'remote';

/** Model capabilities discovered from /v1/models endpoint */
export interface ModelCapabilities {
  contextLength?: number;
  maxCompletionTokens?: number;
}

// ─── Messages ───────────────────────────────────────────────

export interface ConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  contextScope?: 'full' | 'selection' | 'query';
  /** Tool mode (large dossier): what the tools sent to the model, for the analyst */
  toolLog?: ToolLogEntry[];
  /** Tool mode: ids the answer cites that no tool returned */
  unverifiedRefs?: string[];
  /** Tool mode: elements the answer proposes to select on the canvas */
  showIds?: string[];
  /** Tool mode: how the question was handled (route, native tool calls or JSON fallback, reminder) */
  toolInfo?: { route: string; transport: 'native' | 'json'; nudged?: boolean };
  /** Tool mode: DataLake rows the answer cites, linked by their label */
  lakeLinks?: LakeLink[];
  /** Tool mode: rows to select in each DataLake, on the analyst's click (cited rows and the query answered) */
  lakeSelections?: LakeSelection[];
}

/** What an answer offers to select in one DataLake: the rows it cites and its last query's answer */
/** Rows a DataLake selection holds; past that, ZN opens the query in its query panel (its ADD_LIMIT) */
export const LAKE_SELECT_LIMIT = 500;

export interface LakeSelection {
  /** 'dossier' or a referential's id */
  lake: string;
  /** Its name, when the dossier reads several DataLakes */
  name?: string;
  ids: string[];
  query?: string;
  /** Rows the query matches */
  total?: number;
}

/** A DataLake row cited in an answer: its label, its DataLake ('dossier' or a referential's id) and id */
export interface LakeLink {
  label: string;
  lake: string;
  row: string;
}

/** Prefix of a DataLake row among the ids of the chat's entity links (`datalake:<lake>/<row>`) */
export const LAKE_LINK_PREFIX = 'datalake:';

export interface ToolLogEntry {
  tool: string;
  /** Arguments as the model wrote them */
  args: string;
  /** Result as sent to the model (pseudonymized when applicable) */
  result: string;
  error?: string;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Base64 data URIs for vision models (e.g. data:image/jpeg;base64,...) */
  images?: string[];
  /**
   * Marks a stable prompt block for provider-side caching.
   * Anthropic: cache_control breakpoint (90% discount on cached reads).
   * Other providers: system messages are merged in order, stable blocks
   * first, so the local KV-cache prefix stays reusable across tasks.
   */
  cache?: boolean;
}

/** Serialization detail profile — tailors context to the task family.
 *  Tasks in the same family produce byte-identical context blocks,
 *  which is what makes provider-side caching effective. */
export type ContextProfile = 'dialogue' | 'report' | 'analysis';

// ─── Conversation persistence ───────────────────────────────

export interface NeuroneConversation {
  id: string;
  dossierId: DossierId;
  title: string;
  messages: ConversationMessage[];
  createdAt: Date;
  updatedAt: Date;
}

// ─── Context Builder ────────────────────────────────────────

export interface GraphContext {
  dossier: SerializedDossier;
  elements: SerializedElement[];
  links: SerializedLink[];
  comments?: SerializedComment[];
  metrics?: GraphMetrics;
  timeline?: TimelineEntry[];
  tokenEstimate: number;
  /** Labels of the elements found by the ZN query filter; the other elements are attached to them through links */
  queryFocus?: string[];
  /** Labels directly matched by the user query (before 1-hop expansion). Transient, set by buildScopedContext. */
  _matchedLabels?: string[];
}

export interface SerializedDossier {
  name: string;
  description: string;
  startDate: string | null;
  tags: string[];
}

export interface SerializedElement {
  id: string;
  label: string;
  tags: string[];
  properties: Record<string, string | number | boolean | null>;
  confidence: number | null;
  source: string;
  date: string | null;
  dateRange: { start: string; end: string } | null;
  notes: string;
  events: SerializedEvent[];
  extractedTexts: string[];
  /** Set when raw events were sampled/capped during build. */
  eventsSummary?: EventsSummary;
  /** Count of extractedTexts omitted beyond the per-entity cap. */
  extractedTextsOmitted?: number;
}

export interface EventsSummary {
  totalCount: number;
  sampledCount: number;
  dateRange?: { start: string; end: string };
  geoSpan?: { centerLat: number; centerLng: number; spanKm: number };
}

export interface SerializedEvent {
  date: string;
  dateEnd?: string;
  label: string;
  description: string;
  source?: string;
  geo?: { lat: number; lng: number };
}

export interface SerializedLink {
  id: string;
  from: string;
  to: string;
  label: string;
  tags: string[];
  properties: Record<string, string | number | boolean | null>;
  direction: string;
  confidence: number | null;
  source: string;
  date: string | null;
  dateRange: { start: string; end: string } | null;
  notes: string;
}

export interface SerializedComment {
  target: string;
  author: string;
  content: string;
  resolved: boolean;
}

export interface GraphMetrics {
  clusters?: { id: number; size: number; memberLabels: string[] }[];
  centralNodes?: { label: string; score: number }[];
  bridges?: string[];
  isolated?: string[];
}

export interface TimelineEntry {
  date: string;
  dateEnd?: string;
  label: string;
  type: 'element' | 'event' | 'link';
  description: string;
}

// ─── Context menu actions ───────────────────────────────────

export interface NeuroneContextAction {
  type: 'ask' | 'summarize' | 'explain';
  elementIds: ElementId[];
  dossierId: DossierId;
}

// ─── Extraction (Phase 2) ───────────────────────────────────

export interface ExtractedProperty {
  key: string;
  value: string;
  type?: string;
}

export interface ExtractedGeo {
  lat: number;
  lng: number;
}

export interface ExtractedEvent {
  entity: string;
  date: string;
  dateEnd?: string;
  ongoing?: boolean;
  label: string;
  description?: string;
  geo?: ExtractedGeo;
}

export interface ExtractedEntity {
  id: string;
  name: string;
  type: string;
  confidence: number;
  context: string;
  status: 'pending' | 'accepted' | 'rejected' | 'merged';
  matchedElementId?: string;
  matchSimilarity?: number;
  /** LLM-suggested match label (from existing graph elements) */
  suggestedMatch?: string;
  properties?: ExtractedProperty[];
  date?: string;
  geo?: ExtractedGeo;
}

export interface ExtractedRelationship {
  fromEntity: string;
  toEntity: string;
  type: string;
  confidence: number;
  date?: string;
  direction?: string;
  properties?: ExtractedProperty[];
}

export interface ExtractionResult {
  id: string;
  dossierId: string;
  sourceElementIds: string[];
  entities: ExtractedEntity[];
  relationships: ExtractedRelationship[];
  events: ExtractedEvent[];
  createdAt: Date;
}

export interface ExtractionSource {
  elementIds: string[];
  /**
   * `sourceKey`: stable document key for provenance anchors (asset/file SHA-256, or element id for notes).
   * `reference`: how the analyst cites the document ("pièce 12", "scellé 3"…), used instead of the label.
   */
  texts: {
    elementLabel: string; content: string; sourceKey?: string; reference?: string;
    /** Sent by MarkNeurone's reader: the part of the document `content` holds (offsets in its page texts). */
    range?: { page: number; start: number; end: number };
  }[];
  /** Assets whose text could not be read (PDF scanne, extraction echouee). */
  assetsWithoutText?: { elementLabel: string; filename: string; assetId: string }[];
}

/** 'sanitizing' = local GLiNER pre-pass (cloud + sanitization only); 'extracting' = classify + NER call to the LLM. */
export type ExtractionPhase = 'idle' | 'sanitizing' | 'extracting';

// ─── Report Generation (Phase 3) ──────────────────────────────

export type ReportRegister = 'judicial' | 'intelligence' | 'corporate' | 'journalistic' | 'cert';

/** Report template written by the analyst. The prompt is plain text — graph data and output rules are provided by a fixed frame, native prompts are never exposed. */
export interface CustomReportTemplate {
  id: string;
  name: string;
  prompt: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Register or analyst-defined template targeted by a generation. */
export type ReportTarget = ReportRegister | CustomReportTemplate;

/** Per-dossier dialogue preferences (persistent analyst instructions). */
/** Reference given by the analyst to a document, per dossier. */
export interface DocumentRef {
  dossierId: string;
  /** ExtractionSource text `sourceKey` (asset/file SHA-256, or element id). */
  sourceKey: string;
  reference: string;
  updatedAt: Date;
}

export interface DialoguePrefs {
  dossierId: string;
  instructions: string;
  /** The last instructions given for a report of this dossier */
  reportInstructions?: string;
  updatedAt: Date;
}

export interface GeneratedSection {
  title: string;
  content: string;
  processed: string;
}

export interface VerificationWarning {
  severity: 'error' | 'warning' | 'info';
  section: string;
  message: string;
  suggestion?: string;
}

// ─── Impulses (Phase 4) ────────────────────────────────────

export type ImpulseType = 'pattern' | 'gap' | 'anomaly' | 'temporal' | 'suggestion';
export type ImpulseSource = 'algorithmic' | 'llm';

export interface Impulse {
  id: string;
  dossierId: string;
  type: ImpulseType;
  source: ImpulseSource;
  title: string;
  message: string;
  elementLabels?: string[];
  dismissed: boolean;
  createdAt: Date;
  /** Impulse of a DataLake's rows: 'dossier' or the referential's id (none: the graph's) */
  lake?: string;
  /** Its rows, by label, to show them in the DataLake */
  lakeRows?: LakeLink[];
}

// ─── Cross-Analysis (Phase 5) ─────────────────────────────

export type EntityMatchType = 'label' | 'property' | 'tag';
export type CrossPatternType = 'common_modop' | 'structural_parallel' | 'temporal_correlation' | 'common_target' | 'shared_network';

export interface MatchedEntity {
  dossierId: string;
  dossierName: string;
  elementId: string;
  label: string;
  tags: string[];
}

export interface CrossEntityMatch {
  id: string;
  type: EntityMatchType;
  entities: MatchedEntity[];
  matchKey: string;
  matchValue: string;
  similarity: number;
  /** Label matches the data shows to be the same entity: probable (an identifier) or possible (a neighbour) */
  sameEntity?: 'probable' | 'possible';
  /** What shows it: identifier keys ("IBAN"), or "lien avec X" */
  corroboratedBy?: string[];
  dismissed: boolean;
}

export interface CrossPattern {
  id: string;
  type: CrossPatternType;
  title: string;
  description: string;
  involvedDossiers: {
    dossierId: string;
    dossierName: string;
    relevantLabels: string[];
  }[];
  source: 'algorithmic' | 'llm';
  /** Model's observations: what the code could not verify in them */
  checks?: {
    /** Cited elements absent from the dossier given ("Name (Dossier)") */
    unknownLabels?: string[];
    /** Rests only on entities common to the dossiers and very linked in each */
    onlyCommonHubs?: boolean;
  };
  dismissed: boolean;
}

export interface CrossAnalysisResult {
  id: string;
  dossierIds: string[];
  dossierNames: string[];
  createdAt: Date;
  entityMatches: CrossEntityMatch[];
  patterns: CrossPattern[];
  status: 'pending' | 'algorithmic' | 'llm' | 'complete' | 'error';
  error?: string;
  /** Model's observations left out: they cited elements of one dossier only */
  discardedPatterns?: number;
}

// ─── Coherence Analysis ────────────────────────────────────

export type AnomalyCategory = 'temporal' | 'graph' | 'duplicate' | 'factual' | 'synthesis';
export type AnomalySeverity = 'high' | 'medium' | 'low';
export type CoherencePhase =
  | 'idle'
  | 'temporal'
  | 'graph'
  | 'duplicates'
  | 'llm-factual'
  | 'llm-duplicates'
  | 'llm-synthesis'
  | 'llm-impulses'
  | 'complete';

export interface Anomaly {
  id: string;
  category: AnomalyCategory;
  severity: AnomalySeverity;
  title: string;
  description: string;
  elementIds: string[];
  linkIds: string[];
  confidence: number;
  requiresLLM: boolean;
  dismissedAt?: Date;
  detectedAt: Date;
}

/** What an advanced analysis covers, chosen before it runs */
export interface AdvancedAnalysisOptions {
  /** LLM steps to run (the checks without LLM always run) */
  steps: {
    duplicates: boolean;
    factual: boolean;
    synthesis: boolean;
    impulses: boolean;
  };
  /** Element types (first tag) left out of every step; '' = elements without tag */
  excludedTypes: string[];
}

/** LLM step that could not run on some of its batches (provider error) */
export interface LLMStepFailure {
  step: 'duplicates' | 'factual' | 'synthesis' | 'impulses';
  failed: number;
  total: number;
  /** First error message (batches of one step usually fail the same way) */
  message: string;
}

export interface CoherenceReport {
  id: string;
  dossierId: string;
  anomalies: Anomaly[];
  analyzedAt: Date;
  durationMs: number;
  llmUsed: boolean;
  providerType: string;
  stats: {
    elementsAnalyzed: number;
    linksAnalyzed: number;
    temporalChecks: number;
    graphChecks: number;
    llmCalls: number;
  };
  /** LLM steps that failed on some batches: their results are partial */
  llmFailures?: LLMStepFailure[];
  /** What the analysis covered, when it was narrowed before running */
  options?: AdvancedAnalysisOptions;
}

// ─── Features ───────────────────────────────────────────────

export type NeuroneFeature = 'dialogue' | 'extraction' | 'reports' | 'impulses' | 'cross_analysis';
