// ─── Discussion on large dossiers (tool mode) ───────────────
//
// Connects the tool loop (graphTools/toolLoop.ts) to the dossier, the model
// and the privacy settings. Used when the graph context does not fit the
// model window: the model then reads the dossier through the tools.

import type { SynapseConfig, LLMMessage, ToolLogEntry, SanitizeMap } from '../types/neurone.ts';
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
import type { ConversationState, LoopResult, Step, LoopDeps } from './graphTools/toolLoop.ts';

interface ToolConversation { session: ToolSession | null; state: ConversationState }

/** One tool session per conversation: short ids and sets live across its questions */
const conversations = new Map<string, ToolConversation>();

/** Endpoints that refused the tools: the JSON fallback is used for them */
const noNativeTools = new Set<string>();

export function forgetToolConversation(conversationId: string): void {
  conversations.delete(conversationId);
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

function toolModePrompts(instructions: string | undefined, sanitizeMap: SanitizeMap | null, config: SynapseConfig) {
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
      system: withPseudonymNote((sections.system ?? '') + hypothesis + style + extra, sanitizeMap),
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
  info: { route: string; transport: 'native' | 'json'; nudged?: boolean };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Verified element ids become labels; set ids are dropped. No bold is added:
 * the chat already bolds and links known labels, and the model's own bold
 * must not be split.
 */
export function formatToolAnswer(result: LoopResult, labelOf: (uuid: string) => string | undefined): string {
  let text = result.answer;
  for (const c of result.cited) {
    if (c.kind === 'e') {
      const label = labelOf(c.uuid);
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

  const { sections, prompts } = toolModePrompts(input.instructions, sanitizeMap, config);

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
      const user = stateText ? `${stateText}\n\nQuestion : ${question}` : question;
      return sendMessageNonStreaming(routeCfg, [
        { role: 'system', content: sections.route ?? '' },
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

  const result = await runToolLoop({
    question: input.question,
    questionContext: input.frame,
    session,
    state: conv.state,
    prompts,
    deps,
    queryEngine: hostQueryEngine(index),
    privacy,
    dossierCard: () => dossierCard(session),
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
  return {
    result,
    content: result.kind === 'answer' ? formatToolAnswer(result, labelOf) : '',
    toolLog: result.steps.filter((st) => st.kind === 'call').map((st) => ({
      tool: st.tool ?? '',
      args: typeof st.args === 'string' ? st.args : JSON.stringify(st.args ?? {}),
      result: st.result ?? '',
      ...(st.error && { error: st.error }),
    })),
    unverifiedRefs: result.unknownRefs,
    showIds: result.show,
    info: {
      route: result.route ? [result.route.primary, result.route.secondary].filter(Boolean).join(' + ') : '',
      transport,
      ...(result.steps.some((st) => st.kind === 'nudge') && { nudged: true }),
    },
  };
}
