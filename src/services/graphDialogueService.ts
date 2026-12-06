// ─── Discussion on large dossiers (tool mode) ───────────────
//
// Connects the tool loop (graphTools/toolLoop.ts) to the dossier, the model
// and the privacy settings. Used when the graph context does not fit the
// model window: the model then reads the dossier through the tools.

import type { SynapseConfig, LLMMessage, ToolLogEntry, SanitizeMap, LakeLink, LakeSelection } from '../types/neurone.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { sendMessageNonStreaming, sendToolTurn, supportsToolCalling, withTaskBudget } from './synapseService.ts';
import { ProviderError } from './providerError.ts';
import { isRemoteEndpoint } from './endpointLocality.ts';
import { getPrompt, loadPrompt, getServiceT } from './promptsLibrary.ts';
import { buildGraphContext } from './contextBuilderService.ts';
import { buildSanitizeMap, sanitizeText, desanitizeText, withPseudonymNote } from './sanitizationService.ts';
import { buildDossierIndex, hostQueryEngine } from './graphTools/fromHost.ts';
import { ToolSession } from './graphTools/session.ts';
import type { LabelCodec } from './graphTools/session.ts';
import { parseToolDescriptions } from './graphTools/tools.ts';
import { dossierCard, mostLinkedByType } from './graphTools/card.ts';
import { runToolLoop, newConversationState, makeJsonSend, parseSections, renderState } from './graphTools/toolLoop.ts';
import { DOSSIER_LAKE_ID, LAKE_CONTRACT, LAKE_REFERENTIALS_CONTRACT, splitKey } from './graphTools/lakeTools.ts';
import type { LakeAccess, LakeAPI, LakeSource } from './graphTools/lakeTools.ts';
import { getHostAPI } from '../hostAPI.ts';
import type { ConversationState, LoopResult, Step, LoopDeps } from './graphTools/toolLoop.ts';

interface ToolConversation { session: ToolSession | null; state: ConversationState }

/** One tool session per conversation: short ids and sets live across its questions */
const conversations = new Map<string, ToolConversation>();

/** Endpoints that refused the tools: the JSON fallback is used for them */
const noNativeTools = new Set<string>();

export function forgetToolConversation(conversationId: string): void {
  conversations.delete(conversationId);
}

/** Name of the dossier's own DataLake among the sources (the model reads it; the referentials keep theirs) */
export const DOSSIER_LAKE_NAME = 'DataLake du dossier';

/** The reads of the dossier's own DataLake, as those of a referential */
export function dossierReads(api: LakeAPI, dossierId: string): LakeSource['reads'] {
  return {
    count: (sel) => api.count(dossierId, sel),
    linksBetween: (a, b, o) => api.linksBetween(dossierId, a, b, o),
    histogram: (id, buckets, period) => api.histogram(dossierId, id, buckets, period),
    inArea: (bbox, o) => api.inArea(dossierId, bbox, o),
    search: (text, o) => api.search(dossierId, text, o),
    get: (ids, o) => api.get!(dossierId, ids, o),
    contacts: (id, o) => api.contacts!(dossierId, id, o),
    query: (text, o) => api.query!(dossierId, text, o),
    ...(typeof api.linksAmong === 'function' && { linksAmong: (ids: string[], o: { limit: number }) => api.linksAmong!(dossierId, ids, o) }),
    ...(typeof api.groupBy === 'function' && typeof api.linkEnds === 'function' && {
      groupBy: (field: string, o?: Parameters<NonNullable<LakeAPI['groupBy']>>[2]) => api.groupBy!(dossierId, field, o),
      linkEnds: (o: Parameters<NonNullable<LakeAPI['linkEnds']>>[1]) => api.linkEnds!(dossierId, o),
    }),
  };
}

/**
 * The dossier's DataLakes holding rows: its own (contract 6: get, contacts,
 * query) and the referentials it is attached to (contract 7); null when none.
 * Never throws: a DataLake that cannot be read is left out.
 */
export async function readyLake(dossierId: string): Promise<LakeAccess | null> {
  let api: LakeAPI | undefined;
  try { api = getHostAPI().datalake; } catch { return null; }
  if (!api || (api.version ?? 0) < LAKE_CONTRACT
    || typeof api.get !== 'function' || typeof api.contacts !== 'function' || typeof api.query !== 'function') return null;
  const lakes: LakeSource[] = [];
  try {
    if ((await api.available(dossierId)) === 'ready') lakes.push({ id: DOSSIER_LAKE_ID, name: DOSSIER_LAKE_NAME, reads: dossierReads(api, dossierId) });
  } catch { /* its own DataLake unreadable: the referentials may still be */ }
  if (api.version >= LAKE_REFERENTIALS_CONTRACT && typeof api.referentials === 'function' && typeof api.referential === 'function') {
    try {
      for (const r of await api.referentials(dossierId)) {
        if (r.elements + r.links > 0) lakes.push({ id: r.id, name: r.name, reads: api.referential(dossierId, r.id) });
      }
    } catch { /* idem */ }
  }
  if (lakes.length === 0) return null;
  // The DataLake the analyst's view shows (contract 8): named in the landmarks, read first
  let shown: string | undefined;
  if (typeof api.scope === 'function') {
    try {
      const scope = await api.scope(dossierId, { limit: 0 });
      if (scope) shown = scope.referential ?? DOSSIER_LAKE_ID;
    } catch { /* not told: none put first */ }
  }
  if (shown !== undefined && lakes.some((l) => l.id === shown)) lakes.sort((a, b) => Number(b.id === shown) - Number(a.id === shown));
  else shown = undefined;
  const copyOrigin = typeof api.copyOrigin === 'function' ? api.copyOrigin.bind(api) : undefined;
  return { lakes, originProperty: api.originProperty, ...(shown !== undefined && { shown }), ...(copyOrigin && { copyOrigin }) };
}

/** Lines of the dossier card for its DataLakes: name and size (the rows stay out of the graph) */
async function lakeCardLine(lake: LakeAccess | null): Promise<string> {
  if (!lake) return '';
  const lines = await Promise.all(lake.lakes.map(async (l) => {
    const what = (l.id === DOSSIER_LAKE_ID ? l.name : `Référentiel « ${l.name} »`)
      + (l.id === lake.shown ? ' — affiché dans la vue de l\'analyste' : '');
    try {
      const { elements, links } = await l.reads.count();
      return `${what} (hors du graphe, lu avec les outils lake_) : ${elements} éléments, ${links} liens`;
    } catch {
      return `${what} (hors du graphe, lu avec les outils lake_)`;
    }
  }));
  return lines.join('\n');
}

/** Temperature of the tool mode: 0 to 0.3 */
function loopConfig(config: SynapseConfig): SynapseConfig {
  const base = withTaskBudget(config, 'dialogue');
  const t = config.temperature ?? 0.2;
  return { ...base, temperature: Math.min(0.3, Math.max(0, t)) };
}

/** A server that does not take tools answers 400 with a message naming them */
function refusesTools(err: unknown): boolean {
  return err instanceof ProviderError && err.status === 400 && /tool|function/i.test(err.detail);
}

export interface AskWithToolsInput {
  dossierId: string;
  conversationId: string;
  question: string;
  config: SynapseConfig;
  /** Analyst's standing instructions for this dossier, as typed */
  instructions?: string;
  /** Hidden deduction frame of an impulse, sent with this question only */
  frame?: string;
  signal?: AbortSignal;
  onStep?: (step: Step) => void;
}

/** Pseudonym map when data goes to a remote endpoint with pseudonymization on (deterministic) */
export function toolModeSanitizeMap(dossierId: string, config: SynapseConfig): SanitizeMap | null {
  const neurone = useNeuroneStore.getState();
  return isRemoteEndpoint(config) && neurone.sanitizationEnabled
    ? buildSanitizeMap(buildGraphContext(dossierId, 'query'), neurone.sanitizationMode)
    : null;
}

function toolModePrompts(instructions: string | undefined, sanitizeMap: SanitizeMap | null, config: SynapseConfig, lake: boolean) {
  // Answer format and length chosen by the analyst, as in the current mode
  const browser = config.provider === 'transformersjs';
  const length = useNeuroneStore.getState().responseLength;
  const style = browser ? '' : `\n\n${loadPrompt('dialogue-format')}\n\n${loadPrompt(`dialogue-length-${length}`)}`;
  // The tool mode has its own reminders: the current mode's ask for the
  // graph's incoherences, which no tool reports (the model then writes "none")
  const sections = parseSections(getPrompt('dialogue-tools'));
  const reminder = browser ? '' : (sections[`reminder_${length}`] ?? loadPrompt(`dialogue-reminder-${length}`)).trim();
  const descriptions = parseToolDescriptions(loadPrompt('graph-tools'));
  // The analyst's instructions may name people: pseudonymized like the data,
  // before going into their template (whose wording must stay as is)
  const own = instructions?.trim() ?? '';
  const safe = own && sanitizeMap ? sanitizeText(own, sanitizeMap) : own;
  const extra = safe ? `\n\n${loadPrompt('dialogue-consignes').replaceAll('{{INSTRUCTIONS}}', () => safe)}` : '';
  // Hypothesis mode: the tool mode's own wording (the current mode's
  // prompt assumes the whole graph is in the context)
  const hypothesis = !browser && useNeuroneStore.getState().hypothesisMode && sections.hypothesis
    ? `\n\n${sections.hypothesis}` : '';
  return {
    sections,
    prompts: {
      // With a DataLake: how to read it, and that its rows go as they are
      system: withPseudonymNote((sections.system ?? '') + (lake && sections.system_datalake ? `\n\n${sections.system_datalake}` : '') + hypothesis + style + extra, sanitizeMap),
      synthesis: withPseudonymNote((sections.synthesis ?? '') + style + extra, sanitizeMap),
      reminder,
      descriptions,
      requestTools: sections.request_tools ?? '',
      conclude: sections.conclude ?? '',
      useTools: sections.use_tools ?? '',
    },
  };
}

/**
 * Dossier data the first request carries, for the privacy preview: the
 * question, the conversation state and the analyst's own instructions,
 * pseudonymized as sent. Never our prompts (closed, independent of the data).
 */
export function toolModePreview(p: {
  dossierId: string; conversationId: string; config: SynapseConfig;
  question: string; instructions?: string;
}): string {
  const { sanitizeMap, conv, session } = prepareSession(p.dossierId, p.conversationId, p.config);
  const sanitize = (t: string) => sanitizeMap ? sanitizeText(t, sanitizeMap) : t;
  const state = renderState(session, conv.state);
  const own = p.instructions?.trim() ?? '';
  return [own && sanitize(own), sanitize(dossierCard(session)), state && sanitize(state), sanitize(p.question)]
    .filter(Boolean).join('\n\n');
}

export interface ToolAnswer {
  result: LoopResult;
  /** Answer for display: verified ids replaced by bold labels */
  content: string;
  toolLog: ToolLogEntry[];
  unverifiedRefs: string[];
  showIds: string[];
  /** DataLake rows the answer cites, by label: links to them in the DataLake's views */
  lakeLinks: LakeLink[];
  /** Rows to select in each DataLake on the analyst's click: those cited, and the last query's answer */
  lakeSelections: LakeSelection[];
  info: { route: string; transport: 'native' | 'json'; nudged?: boolean };
}

/** Per DataLake, the rows an answer cites and the last query it ran there (a query matching nothing left out) */
function lakeSelections(links: LakeLink[], queries: Map<string, { text: string; total: number }>): LakeSelection[] {
  const byLake = new Map<string, LakeSelection>();
  const of = (lake: string) => byLake.get(lake) ?? byLake.set(lake, { lake, ids: [] }).get(lake)!;
  for (const l of links) if (!of(l.lake).ids.includes(l.row)) of(l.lake).ids.push(l.row);
  for (const [lake, q] of queries) if (q.total > 0) Object.assign(of(lake), { query: q.text, total: q.total });
  return [...byLake.values()];
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verified element ids become labels; set ids are dropped. No bold is added:
 * the chat already bolds and links known labels, and the model's own bold
 * must not be split.
 */
export function formatToolAnswer(
  result: LoopResult,
  labelOf: (uuid: string) => string | undefined,
  /** Label of a DataLake row (d ids) */
  lakeLabelOf: (rowId: string) => string | undefined = () => undefined,
): string {
  let text = result.answer;
  const labelFor = (c: LoopResult['cited'][number]) => c.kind === 'e' ? labelOf(c.uuid) : c.kind === 'd' ? lakeLabelOf(c.uuid) : undefined;
  const byRef = new Map(result.cited.map((c) => [c.ref, c]));
  // Several ids in one parenthesis ("(d3 à d5)", "(e2, d4)"): their labels once, or nothing when the
  // text just before already names them (the rows of one site share a label)
  text = text.replace(/\s*[(\[]\s*`?\b[ed]\d{1,5}\b`?(?:\s*(?:,|;|à|-|–|et|\/)\s*`?\b[ed]\d{1,5}\b`?)+\s*[)\]]/g, (group: string, offset: number, whole: string) => {
    const refs = [...group.matchAll(/\b[ed]\d{1,5}\b/g)].map((m) => byRef.get(m[0]));
    if (refs.some((c) => !c)) return group;
    const labels = [...new Set(refs.map((c) => labelFor(c!)).filter((l): l is string => !!l))];
    if (labels.length === 0) return group;
    const before = whole.slice(0, offset).replace(/[*\s]+$/, '');
    if (labels.every((l) => before.endsWith(l))) return '';
    return ` (${labels.join(', ')})`;
  });
  for (const c of result.cited) {
    if (c.kind === 'e' || c.kind === 'd') {
      const label = c.kind === 'e' ? labelOf(c.uuid) : lakeLabelOf(c.uuid);
      if (!label) continue;
      const esc = escapeRe(label);
      const ref = c.ref;
      text = text
        // "Label (e6)", "**Label** [e6]": the id goes, the label stays as written
        .replace(new RegExp(`(${esc}\\*{0,2})\\s*[(\\[]\\s*\`?${ref}\`?\\s*[)\\]]`, 'g'), '$1')
        // "Label e6", "Label, e6", "Label – e6"
        .replace(new RegExp(`(${esc}\\*{0,2})[\\s,:–-]+\`?${ref}\`?\\b`, 'g'), '$1')
        // "e12 Label", "e12 : Label" (the id written first, as in a list)
        .replace(new RegExp(`[(\\[]?\`?\\b${ref}\\b\`?[)\\]]?[\\s:–-]+(\\*{0,2}${esc})`, 'g'), '$1')
        // id alone: its label
        .replace(new RegExp(`[(\\[]\\s*\`?${ref}\`?\\s*[)\\]]`, 'g'), `(${label})`)
        .replace(new RegExp(`\`?\\b${ref}\\b\`?`, 'g'), label);
    } else {
      text = text.replace(new RegExp(`\\s*\\(${c.ref}\\)`, 'g'), '');
    }
  }
  // Set ids mean nothing to the analyst: drop those the model left in
  text = text
    .replace(/\s*\(`?s\d{1,4}`?\)/g, '')
    .replace(/`s\d{1,4}`\s*/g, '')
    .replace(/(\b[Ee]nsembles?)\s+s\d{1,4}\b/g, '$1');
  return text.replace(/[ \t]+\n/g, '\n').replace(/ {2,}/g, ' ').trim();
}

/**
 * The conversation's tool session on the current dossier, with its
 * pseudonymization: shared by the preview and the request, so the short
 * ids the preview shows are those sent.
 */
function prepareSession(dossierId: string, conversationId: string, config: SynapseConfig) {
  // Pseudonymize what leaves the machine, as the other features do
  const sanitizeMap = toolModeSanitizeMap(dossierId, config);
  const privacy = sanitizeMap
    ? { sanitize: (t: string) => sanitizeText(t, sanitizeMap), desanitize: (t: string) => desanitizeText(t, sanitizeMap) }
    : null;
  const codec: LabelCodec = sanitizeMap
    ? {
      encode: (_id, label) => sanitizeText(label, sanitizeMap),
      decode: (text) => { const real = desanitizeText(text, sanitizeMap); return real !== text ? real : null; },
    }
    : { encode: (_id, label) => label, decode: () => null };

  const index = buildDossierIndex(dossierId);
  let conv = conversations.get(conversationId);
  if (!conv) { conv = { session: null, state: newConversationState() }; conversations.set(conversationId, conv); }
  if (conv.session) conv.session.rebind(index, codec);
  else conv.session = new ToolSession(index, codec);
  return { sanitizeMap, privacy, index, conv, session: conv.session };
}

export async function askWithTools(input: AskWithToolsInput): Promise<ToolAnswer> {
  const { dossierId, config, signal } = input;
  const { sanitizeMap, privacy, index, conv, session } = prepareSession(dossierId, input.conversationId, config);

  const lake = await readyLake(dossierId);
  const lakeLine = await lakeCardLine(lake);
  const { sections, prompts } = toolModePrompts(input.instructions, sanitizeMap, config, !!lake);

  const cfg = loopConfig(config);
  const endpointKey = `${config.provider}|${config.endpoint}|${config.model}`;
  // Ollama: one window for the whole question, so the model is not reloaded mid-loop
  const numCtx = (cfg.maxTokens ?? 4096) > 4096 ? 32768 : 16384;

  let transport: 'native' | 'json' = 'native';
  const jsonSend0 = makeJsonSend(async (messages) => {
    const text = await sendMessageNonStreaming(cfg, messages as LLMMessage[], signal, true);
    return { text, truncated: /Reponse tronquee/.test(text) };
  }, sections.json ?? '');
  const jsonSend: LoopDeps['send'] = (messages, tools) => { transport = 'json'; return jsonSend0(messages, tools); };

  const deps: LoopDeps = {
    async route(question, stateText) {
      // Room for reasoning models to think before the short JSON answer
      const routeCfg = { ...withTaskBudget(config, 'classify'), temperature: 0 };
      routeCfg.maxTokens = Math.max(1024, routeCfg.maxTokens ?? 0);
      // The DataLakes and their size: a question on what only they hold (a list of elected people) is theirs
      const lakes = lakeLine ? `DataLakes du dossier :\n${privacy ? privacy.sanitize(lakeLine) : lakeLine}` : '';
      const user = [lakes, stateText, `Question : ${question}`].filter(Boolean).join('\n\n');
      return sendMessageNonStreaming(routeCfg, [
        // The DataLake category only when there is one
        { role: 'system', content: (sections.route ?? '').replaceAll('{{DATALAKE}}', () => lake && sections.route_datalake ? `${sections.route_datalake}\n` : '') },
        { role: 'user', content: user },
      ], signal, true);
    },
    async send(messages, tools) {
      if (!supportsToolCalling(config) || noNativeTools.has(endpointKey)) return jsonSend(messages, tools);
      try {
        return await sendToolTurn(cfg, messages, tools, { signal, numCtx });
      } catch (err) {
        if (!refusesTools(err)) throw err;
        noNativeTools.add(endpointKey);
        return jsonSend(messages, tools);
      }
    },
  };

  // Queries of an earlier answer left noted (a failed one) are not this answer's
  session.takeLakeQueries();
  const result = await runToolLoop({
    question: input.question,
    questionContext: input.frame,
    session,
    state: conv.state,
    prompts,
    deps,
    queryEngine: hostQueryEngine(index),
    lake,
    privacy,
    dossierCard: () => [dossierCard(session), lakeLine].filter(Boolean).join('\n'),
    synthesisFooter: () => {
      const groups = mostLinkedByType(session);
      if (groups.length === 0) return '';
      const t = getServiceT();
      return [`${t('tools_most_linked')} :`, ...groups.map((g) =>
        `- ${g.type} : ${g.items.map((e) => `${e.label} (${e.degree})`).join(', ')}`)].join('\n');
    },
    onStep: input.onStep,
  });
  const labelOf = (uuid: string) => index.elements.get(uuid)?.label;
  const lakeLinks: LakeLink[] = result.cited.flatMap((c) => {
    if (c.kind !== 'd') return [];
    const label = session.lakeLabel(c.uuid);
    const { lakeId, rowId } = splitKey(c.uuid);
    return label ? [{ label, lake: lakeId, row: rowId }] : [];
  });
  const queries = session.takeLakeQueries();
  return {
    result,
    content: result.kind === 'answer' ? formatToolAnswer(result, labelOf, (id) => session.lakeLabel(id) || undefined) : '',
    toolLog: result.steps.filter((st) => st.kind === 'call').map((st) => ({
      tool: st.tool ?? '',
      args: typeof st.args === 'string' ? st.args : JSON.stringify(st.args ?? {}),
      result: st.result ?? '',
      ...(st.error && { error: st.error }),
    })),
    unverifiedRefs: result.unknownRefs,
    showIds: result.show,
    lakeLinks,
    lakeSelections: result.kind === 'answer' && lake
      ? lakeSelections(lakeLinks, queries).map((sel) => lake.lakes.length > 1
        ? { ...sel, name: lake.lakes.find((l) => l.id === sel.lake)?.name } : sel)
      : [],
    info: {
      route: result.route ? [result.route.primary, result.route.secondary].filter(Boolean).join(' + ') : '',
      transport,
      ...(result.steps.some((st) => st.kind === 'nudge') && { nudged: true }),
    },
  };
}
