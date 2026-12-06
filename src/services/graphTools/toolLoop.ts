// ─── Tool loop: one question answered with the graph tools ──
//
// The orchestrator of the discussion on large dossiers. The model never
// reads the dossier: it calls the tools, the code runs them and keeps the
// state. Pure module: the model is reached through injected functions
// (native tool calling or the JSON fallback), so the loop is tested without
// a network.

import type { ToolSession } from './session.ts';
import type { QueryEngine, ToolDescriptions, ToolName } from './tools.ts';
import { TOOL_NAMES, runTool, toolDefinitions } from './tools.ts';
import type { LakeAccess, LakeToolName } from './lakeTools.ts';
import { isLakeTool, lakeToolAvailable, lakeToolDefinitions, runLakeTool } from './lakeTools.ts';
import type { ToolSpec, ToolTurnMessage, ToolTurnResult, ToolCall } from '../toolProtocol.ts';
import { promptChars } from '../toolProtocol.ts';

// ─── Routing ───────────────────────────────────────────────

export const CATEGORIES = ['entite', 'liaison', 'ensemble', 'temporel', 'comptage', 'datalake', 'synthese', 'hors_perimetre'] as const;
export type Category = typeof CATEGORIES[number];

/** A graph tool, or a DataLake tool (lake_…) */
export type AnyToolName = ToolName | LakeToolName;

/** Tools of each category, by priority. Synthesis and out-of-scope take no tools. */
export const CATEGORY_TOOLS: Record<Category, AnyToolName[]> = {
  entite: ['find', 'get', 'links', 'neighborhood', 'timeline', 'compare'],
  liaison: ['find', 'compare', 'path', 'intermediaries', 'get'],
  ensemble: ['select', 'filter', 'combine', 'rank', 'intermediaries', 'get', 'stats', 'expand'],
  temporel: ['timeline', 'links', 'select', 'stats'],
  comptage: ['select', 'filter', 'stats'],
  // Only when the dossier has a DataLake ready (LoopInput.lake)
  // lake_search is always exposed with a DataLake (CORE_LAKE_TOOLS)
  datalake: ['lake_get', 'lake_near', 'lake_contacts', 'lake_links', 'lake_query', 'lake_group', 'lake_activity'],
  synthese: [],
  hors_perimetre: [],
};
/** Categories request_tools can add: datalake only with a DataLake */
function toolCategories(lake: boolean): Category[] {
  return CATEGORIES.filter((c) => CATEGORY_TOOLS[c].length > 0 && (lake || c !== 'datalake'));
}

export interface Route { primary: Category; secondary?: Category | null }

/** Read a routing answer; unreadable → a broad default */
export function parseRoute(raw: string): Route {
  let obj: any = null;
  try { obj = JSON.parse(raw); } catch {
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) { try { obj = JSON.parse(m[0]); } catch { obj = null; } }
  }
  const norm = (v: unknown): Category | null => {
    if (typeof v !== 'string') return null;
    const k = v.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/[\s-]+/g, '_');
    return (CATEGORIES as readonly string[]).includes(k) ? k as Category : null;
  };
  const primary = norm(obj?.primary ?? obj?.categorie ?? obj?.category);
  if (!primary) return { primary: 'ensemble', secondary: 'entite' };
  const secondary = norm(obj?.secondary ?? obj?.secondaire);
  return { primary, secondary: secondary && secondary !== primary ? secondary : null };
}

export const MAX_EXPOSED_TOOLS = 10;
const REQUEST_TOOLS = 'request_tools';

/** Search and card: useful to nearly every question, always exposed */
const CORE_TOOLS: ToolName[] = ['find', 'get'];
/** With a DataLake: its search too, so a name only the DataLake holds is found on any route */
const CORE_LAKE_TOOLS: LakeToolName[] = ['lake_search'];

/** Tools exposed for a route: the primary category's, then the secondary's by priority, under the cap */
export function exposedTools(route: Route, lake = false): AnyToolName[] {
  const out: AnyToolName[] = [...CORE_TOOLS, ...(lake ? CORE_LAKE_TOOLS : [])];
  const room = MAX_EXPOSED_TOOLS - 1; // request_tools takes one place
  for (const t of CATEGORY_TOOLS[route.primary]) if (!out.includes(t) && out.length < room) out.push(t);
  if (route.secondary) for (const t of CATEGORY_TOOLS[route.secondary]) if (!out.includes(t) && out.length < room) out.push(t);
  return out;
}

function requestToolsSpec(description: string, categories: Category[]): ToolSpec {
  return {
    name: REQUEST_TOOLS,
    description,
    parameters: {
      type: 'object',
      properties: { category: { type: 'string', enum: [...categories] } },
      required: ['category'],
      additionalProperties: false,
    },
  };
}

// ─── Conversation state (kept by the code between questions) ─

export interface Exchange {
  question: string;
  cited: string[];
  /** Elements the tools were asked about (get, neighborhood, timeline, path): the subject */
  focus?: string[];
  /** Start of the answer, real names (pseudonymized when sent) */
  answer?: string;
}
export interface ConversationState { exchanges: Exchange[] }

export function newConversationState(): ConversationState {
  return { exchanges: [] };
}

/** State sent with a question: active sets, cited objects, one line per earlier exchange */
export function renderState(session: ToolSession, state: ConversationState): string {
  const lines: string[] = [];
  const sets = session.activeSets();
  if (sets.length > 0) {
    lines.push('Ensembles actifs :');
    for (const s of sets.slice(-10)) lines.push(`- ${s.id} = ${s.definition} (${s.ids.size})`);
  }
  const cited = new Set<string>();
  for (const ex of state.exchanges) for (const c of ex.cited) cited.add(c);
  // Graph elements and DataLake rows
  const isObject = (c: string) => c.startsWith('e') || c.startsWith('d');
  const objects = [...cited].filter(isObject).slice(-15);
  if (objects.length > 0) {
    lines.push('Objets cités :');
    for (const ref of objects) {
      if (session.uuid(ref)) lines.push(`- ${ref} ${session.refLabel(ref)}`.trimEnd());
    }
  }
  if (state.exchanges.length > 0) {
    // Most recent last: a follow-up ("et ses liens ?") refers to the last subject
    lines.push('Échanges précédents (le dernier en bas) :');
    const named = (ref: string) => { const l = session.refLabel(ref); return l ? `${l} (${ref})` : ref; };
    const recent = state.exchanges.slice(-6);
    recent.forEach((ex, i) => {
      lines.push(`${i + 1}. Question : ${ex.question.slice(0, 160)}`);
      const subject = (ex.focus?.length ? ex.focus : ex.cited.filter(isObject)).slice(0, 3);
      if (subject.length > 0) lines.push(`   Sujet : ${subject.map(named).join(', ')}`);
      if (ex.answer) lines.push(`   Réponse : ${ex.answer}`);
    });
  }
  return lines.join('\n');
}

// ─── Loop ──────────────────────────────────────────────────

export interface LoopPrompts {
  /** System prompt of the tool mode (sent as is: pseudonymize any dossier data in it beforehand) */
  system: string;
  /** Tool descriptions (prompts/graph-tools.md), `conventions` included */
  descriptions: ToolDescriptions;
  /** Description of request_tools */
  requestTools: string;
  /** Asks the model to conclude (call limit reached) */
  conclude: string;
  /** Asks the model to consult the tools when it answered without calling any */
  useTools: string;
  /** Short reminder appended to the question (answer length), sent as is */
  reminder?: string;
  /** System prompt of the fixed synthesis route */
  synthesis: string;
}

export interface Privacy {
  sanitize(text: string): string;
  desanitize(text: string): string;
}

export interface LoopDeps {
  /** Routing call: returns the model's raw answer (JSON expected) */
  route(question: string, stateText: string): Promise<string>;
  /** One model turn with tools */
  send(messages: ToolTurnMessage[], tools: ToolSpec[]): Promise<ToolTurnResult>;
}

export type StepKind = 'route' | 'call' | 'nudge' | 'answer' | 'failure';
export interface Step {
  kind: StepKind;
  tool?: string;
  args?: unknown;
  /** Result sent to the model (after pseudonymization) or error code */
  result?: string;
  error?: string;
  route?: Route;
  ms: number;
}

/** uuid: a graph id, a DataLake row id (d, k), or the set's own id (s) */
export interface CitedRef { ref: string; uuid: string; kind: 'e' | 'l' | 'v' | 's' | 'd' | 'k' }

export interface LoopResult {
  kind: 'answer' | 'failure';
  /** Final answer, pseudonyms restored, display line removed */
  answer: string;
  cited: CitedRef[];
  /** Ids written in the answer that no tool returned in this conversation */
  unknownRefs: string[];
  /** Element UUIDs to select on the canvas */
  show: string[];
  route: Route | null;
  steps: Step[];
  failure?: { code: 'truncated' | 'too_many_calls' | 'invalid_calls' | 'empty'; message: string };
}

export interface LoopInput {
  question: string;
  /** Hidden context sent with this question only (impulse deduction frame), not kept in the state */
  questionContext?: string;
  session: ToolSession;
  state: ConversationState;
  prompts: LoopPrompts;
  deps: LoopDeps;
  queryEngine?: QueryEngine | null;
  /** The dossier's DataLake when it is ready: its tools and category are offered */
  lake?: LakeAccess | null;
  privacy?: Privacy | null;
  /** Deterministic dossier card for the synthesis route */
  dossierCard?: () => string;
  /** Text the code appends to a synthesis answer (real names, never sent to the model) */
  synthesisFooter?: () => string;
  maxCalls?: number;
  /** Called after each step (progress display) */
  onStep?: (step: Step) => void;
  /** Characters of transcript before old tool results are compacted */
  inputBudgetChars?: number;
  now?: () => number;
}

const REF_RE = /\b([elvsdk])(\d{1,5})\b/g;

/** Short ids appearing as JSON string values in a tool result */
function refsInResult(json: string, into: Set<string>): void {
  for (const m of json.matchAll(/"([elvsdk]\d{1,5})"/g)) into.add(m[1]!);
}

function callKey(call: ToolCall): string {
  const args = call.arguments ?? {};
  const sorted = Object.keys(args).sort().map((k) => [k, args[k]]);
  return call.name + JSON.stringify(sorted);
}

/** Keep the transcript within budget: oldest tool results become one line */
function compact(messages: ToolTurnMessage[], tools: ToolSpec[], budget: number): void {
  for (const m of messages) {
    if (promptChars(messages, tools) <= budget) return;
    if (m.role !== 'tool' || m.content.startsWith('{"compacted"')) continue;
    let size: unknown;
    try { const o = JSON.parse(m.content); size = o.size ?? o.total ?? o.shown; } catch { size = undefined; }
    m.content = JSON.stringify({ compacted: true, tool: m.name, ...(size !== undefined && { size }) });
  }
}

/** "[afficher: s2, e12]" anywhere, or "afficher: …" alone on its line */
const SHOW_INLINE = /\[\s*(?:afficher|show)\s*:\s*([^\]\n]*)\]/gi;
const SHOW_LINE = /^\s*(?:afficher|show)\s*:\s*([^\n]*)$/gim;

export async function runToolLoop(input: LoopInput): Promise<LoopResult> {
  const now = input.now ?? (() => Date.now());
  const { session, state, prompts, deps } = input;
  const privacy = input.privacy ?? null;
  const sanitize = (t: string) => privacy ? privacy.sanitize(t) : t;
  const maxCalls = input.maxCalls ?? 10;
  const budget = input.inputBudgetChars ?? 36000;
  const steps: Step[] = [];
  const record = (step: Step) => { steps.push(step); input.onStep?.(step); };
  const seenRefs = new Set<string>();
  /** Elements the tools were asked about in this question */
  const focus: string[] = [];
  // Refs already given in earlier exchanges stay citable
  for (const ex of state.exchanges) for (const c of ex.cited) seenRefs.add(c);

  const stateText = renderState(session, state);
  const question = sanitize(input.question)
    + (input.questionContext?.trim() ? `\n\n${sanitize(input.questionContext.trim())}` : '');

  // ── Routing ──
  let t0 = now();
  const lake = input.lake ?? null;
  let route = parseRoute(await deps.route(question, sanitize(stateText)));
  // No DataLake: its category means nothing here
  if (!lake && route.primary === 'datalake') route = { primary: route.secondary ?? 'entite', secondary: null };
  if (!lake && route.secondary === 'datalake') route = { primary: route.primary, secondary: null };
  // With a DataLake, a question the router finds outside the graph may be on what only the DataLakes hold
  // (a list of elected people): their tools read it, and say so when nothing is there
  if (lake && route.primary === 'hors_perimetre') route = { primary: 'datalake', secondary: null };
  if (lake && route.primary === 'synthese' && route.secondary === 'datalake') route = { primary: 'datalake', secondary: null };
  // A question naming an element of the dossier is about that element, not a
  // synthesis: small models misroute it there and answer from the card alone
  if ((route.primary === 'synthese' || route.primary === 'hors_perimetre')
    && session.index.elementsNamedIn(input.question).length > 0) {
    route = { primary: 'entite', secondary: null };
  }
  record({ kind: 'route', route, ms: now() - t0 });

  const result = (partial: Partial<LoopResult> & Pick<LoopResult, 'kind'>): LoopResult => ({
    answer: '', cited: [], unknownRefs: [], show: [], route, steps, ...partial,
  });


  const conventions = [prompts.descriptions.conventions, lake && prompts.descriptions.datalake].filter(Boolean).join('\n\n');
  // Only the parts carrying dossier data are pseudonymized: the instructions
  // are ours (and their examples must not be rewritten into pseudonyms)
  // Landmarks computed by the code (types, frequent links, most linked
  // elements): the model uses the dossier's own type names instead of guessing
  const reminder = prompts.reminder ? `\n\n${prompts.reminder}` : '';
  const landmarks = input.dossierCard?.() ?? '';
  for (const m of landmarks.matchAll(REF_RE)) seenRefs.add(m[0]);
  const system = [
    prompts.system,
    conventions,
    landmarks && `Repères du dossier :\n${sanitize(landmarks)}`,
    stateText && `État de la conversation :\n${sanitize(stateText)}`,
  ]
    .filter(Boolean).join('\n\n');

  // ── Fixed synthesis route: deterministic card, no tools ──
  // Out of scope goes the same way: a small model misroutes questions about
  // the dossier itself there, so the model sees the card and says it if the
  // question really has nothing to do with the dossier
  if (route.primary === 'synthese' || route.primary === 'hors_perimetre') {
    const card = input.dossierCard?.() ?? '';
    const messages: ToolTurnMessage[] = [
      { role: 'system', content: [prompts.synthesis, conventions].filter(Boolean).join('\n\n'), cache: true },
      { role: 'user', content: `${sanitize(card)}\n\nQuestion : ${question}${reminder}` },
    ];
    for (const m of card.matchAll(REF_RE)) seenRefs.add(m[0]);
    t0 = now();
    const res = await deps.send(messages, []);
    if (res.stop === 'length') {
      record({ kind: 'failure', error: 'truncated', ms: now() - t0 });
      return result({ kind: 'failure', failure: { code: 'truncated', message: 'Réponse tronquée par le budget de sortie.' } });
    }
    record({ kind: 'answer', ms: now() - t0 });
    const done = finish(res.text);
    // The most linked elements, listed by the code: exact whatever the model wrote
    const footer = route.primary === 'synthese' ? input.synthesisFooter?.() : '';
    if (footer) done.answer = `${done.answer}\n\n${footer}`;
    return done;
  }

  // ── Tool loop ──
  let exposed = exposedTools(route, !!lake);
  let requestUsed = false;
  const called = new Set<string>();
  const categories = toolCategories(!!lake);
  const specs = (): ToolSpec[] => [
    ...[
      ...toolDefinitions(exposed.filter((t): t is ToolName => !isLakeTool(t)), prompts.descriptions, { where: !!input.queryEngine }),
      ...(lake ? lakeToolDefinitions(exposed.filter((t) => lakeToolAvailable(t, lake)), prompts.descriptions) : []),
    ].map((d) => ({
      name: d.name, description: d.description, parameters: d.parameters as unknown as Record<string, unknown>,
    })),
    requestToolsSpec(prompts.requestTools, categories),
  ];
  const messages: ToolTurnMessage[] = [
    { role: 'system', content: system, cache: true },
    { role: 'user', content: question + reminder },
  ];
  const seenCalls = new Set<string>();
  let calls = 0;
  let invalidInARow = 0;
  let concluding = false;
  let nudged = false;

  for (;;) {
    compact(messages, specs(), budget);
    t0 = now();
    const res = await deps.send(messages, specs());
    if (res.stop === 'length') {
      record({ kind: 'failure', error: 'truncated', ms: now() - t0 });
      return result({ kind: 'failure', failure: { code: 'truncated', message: 'Réponse tronquée par le budget de sortie.' } });
    }
    if (res.toolCalls.length === 0) {
      // Answered without reading the dossier: one reminder, then the answer is taken as is
      if (calls === 0 && !nudged && prompts.useTools) {
        nudged = true;
        record({ kind: 'nudge', ms: now() - t0 });
        messages.push({ role: 'assistant', content: res.text, providerBlocks: res.providerBlocks });
        messages.push({ role: 'user', content: prompts.useTools });
        continue;
      }
      if (!res.text.trim()) {
        record({ kind: 'failure', error: 'empty', ms: now() - t0 });
        return result({ kind: 'failure', failure: { code: 'empty', message: 'Le modèle n\'a rien répondu.' } });
      }
      record({ kind: 'answer', ms: now() - t0 });
      return finish(res.text);
    }
    if (concluding) {
      record({ kind: 'failure', error: 'too_many_calls', ms: now() - t0 });
      return result({ kind: 'failure', failure: { code: 'too_many_calls', message: `Pas de réponse après ${maxCalls} appels d'outils.` } });
    }

    messages.push({ role: 'assistant', content: res.text, toolCalls: res.toolCalls, providerBlocks: res.providerBlocks });
    for (const raw of res.toolCalls) {
      calls++;
      const t1 = now();
      // The provider gets its call back as written; it runs as meant
      const call = callAsMeant(raw);
      const out = await executeCall(call);
      const content = sanitize(JSON.stringify(out));
      const isError = 'error' in out;
      if (!isError) refsInResult(content, seenRefs);
      messages.push({ role: 'tool', toolCallId: raw.id, name: raw.name, content, ...(isError && { isError: true }) });
      record({ kind: 'call', tool: call.name, args: call.arguments ?? call.rawArguments, result: content, ...(isError && { error: String(out.error) }), ms: now() - t1 });
      if (out.error === 'invalid_json' || out.error === 'invalid_arguments' || out.error === 'unknown_tool') invalidInARow++;
      else invalidInARow = 0;
    }
    // One retry after an invalid call, then an explicit failure
    if (invalidInARow >= 2) {
      record({ kind: 'failure', error: 'invalid_calls', ms: 0 });
      return result({ kind: 'failure', failure: { code: 'invalid_calls', message: 'Le modèle n\'arrive pas à formuler un appel d\'outil valide.' } });
    }
    if (calls >= maxCalls) {
      concluding = true;
      messages.push({ role: 'user', content: prompts.conclude });
    }
  }

  async function executeCall(call: ToolCall): Promise<Record<string, unknown>> {
    if (call.arguments === null) {
      return { error: 'invalid_json', message: 'Arguments illisibles : envoyez un objet JSON valide.', received: call.rawArguments.slice(0, 200) };
    }
    if (call.name === REQUEST_TOOLS) return requestTools(call.arguments);
    if (!exposed.includes(call.name as AnyToolName)) {
      const known = (TOOL_NAMES as readonly string[]).includes(call.name) || (!!lake && isLakeTool(call.name));
      return known
        ? { error: 'tool_not_exposed', message: `Outil « ${call.name} » non disponible pour cette question : utilisez request_tools.` }
        : { error: 'unknown_tool', message: `Outil inconnu « ${call.name} ».`, tools: [...exposed, REQUEST_TOOLS] };
    }
    const key = callKey(call);
    if (seenCalls.has(key)) {
      return { error: 'repeated_call', message: 'Appel identique déjà fait : concluez avec les résultats obtenus.' };
    }
    seenCalls.add(key);
    called.add(call.name);
    const out = lake && isLakeTool(call.name)
      // Pseudonyms the model wrote are read as the real text in the DataLake
      ? await runLakeTool(call.name, call.arguments, { session, lake, decode: privacy ? (t) => privacy.desanitize(t) : undefined })
      : runTool(call.name, call.arguments, { session, queryEngine: input.queryEngine });
    // The element the call was about: the subject of this exchange
    if (!('error' in out)) {
      const subject = call.name === 'get' || call.name === 'neighborhood' ? out.id ?? out.of
        : call.name === 'path' ? (out.path as any[] | undefined)?.[0]?.id
          : call.name === 'lake_get' ? out.id
            : call.name === 'lake_contacts' || call.name === 'lake_activity' ? (out.of as { id?: string } | undefined)?.id
              : undefined;
      if (typeof subject === 'string' && /^[ed]\d+$/.test(subject) && !focus.includes(subject)) focus.push(subject);
    }
    return out;
  }

  /** Adds a category's tools once per question, dropping uncalled ones over the cap */
  function requestTools(args: Record<string, unknown>): Record<string, unknown> {
    const category = String(args.category ?? '');
    if (!(categories as readonly string[]).includes(category)) {
      return { error: 'invalid_arguments', message: `category vaut ${categories.join(', ')}.` };
    }
    if (requestUsed) return { error: 'already_used', message: 'request_tools ne sert qu\'une fois par question.' };
    requestUsed = true;
    const wanted = CATEGORY_TOOLS[category as Category].filter((t) => !exposed.includes(t));
    const room = MAX_EXPOSED_TOOLS - 1;
    let next = [...exposed, ...wanted];
    // Over the cap: drop the lowest-priority tools not called yet, from the end
    for (let i = next.length - 1; next.length > room && i >= 0; i--) {
      const t = next[i]!;
      if (!called.has(t) && !wanted.includes(t)) next.splice(i, 1);
    }
    if (next.length > room) next = next.slice(0, room);
    const added = next.filter((t) => !exposed.includes(t));
    const removed = exposed.filter((t) => !next.includes(t));
    exposed = next;
    return { added, ...(removed.length > 0 && { removed }), tools: [...exposed] };
  }

  function finish(rawAnswer: string): LoopResult {
    let answer = privacy ? privacy.desanitize(rawAnswer) : rawAnswer;
    // Display request: ids, or names the model wrote instead
    const showItems: string[] = [];
    const takeShow = (_m: string, list: string) => {
      for (const item of list.split(/[,;]/)) if (item.trim()) showItems.push(item.trim());
      return '';
    };
    answer = answer.replace(SHOW_INLINE, takeShow).replace(SHOW_LINE, takeShow).replace(/[ \t]+$/gm, '').trim();
    const cited: CitedRef[] = [];
    const unknown: string[] = [];
    const seen = new Set<string>();
    for (const m of answer.matchAll(REF_RE)) {
      const ref = m[0];
      if (seen.has(ref)) continue;
      seen.add(ref);
      const uuid = ref.startsWith('s') ? (session.getSet(ref) ? ref : null) : session.uuid(ref);
      if (uuid && seenRefs.has(ref)) cited.push({ ref, uuid, kind: ref[0] as CitedRef['kind'] });
      else unknown.push(ref);
    }
    // Only what the tools returned in this conversation is shown
    const seenUuids = new Set([...seenRefs].map((r) => session.uuid(r)).filter((u): u is string => !!u));
    const show = new Set<string>();
    for (const item of showItems) {
      const r = item.replace(/`/g, '').toLowerCase();
      if (/^s\d+$/.test(r)) {
        const set = seenRefs.has(r) ? session.getSet(r) : null;
        if (set) for (const id of set.ids) show.add(id);
      } else if (/^e\d+$/.test(r)) {
        const uuid = seenRefs.has(r) ? session.uuid(r) : null;
        if (uuid) show.add(uuid);
      } else {
        const found = session.resolveElement(item);
        if ('id' in found && seenUuids.has(found.id)) show.add(found.id);
      }
    }
    for (const c of cited) if (c.kind === 's') session.markCited(c.ref);
    const firstSentence = answer.replace(/\s+/g, ' ').match(/^.{0,200}?[.!?](\s|$)/)?.[0] ?? answer.replace(/\s+/g, ' ').slice(0, 200);
    state.exchanges.push({
      question: input.question,
      cited: cited.map((c) => c.ref),
      ...(focus.length > 0 && { focus: focus.slice(0, 3) }),
      answer: firstSentence.trim(),
    });
    return result({ kind: 'answer', answer, cited, unknownRefs: unknown, show: [...show] });
  }
}

// ─── JSON fallback (models without native tool calling) ────

/**
 * A `send` for models without tool calling: the tools are described in the
 * system prompt, the model answers `{"action": name, "args": {…}}` or
 * `{"answer": "…"}` in JSON mode, and tool results come back as user turns.
 * `sendJson` sends plain messages in JSON mode and returns the raw text.
 */
export function makeJsonSend(
  sendJson: (messages: { role: 'system' | 'user' | 'assistant'; content: string }[]) => Promise<{ text: string; truncated: boolean }>,
  instructions: string,
): LoopDeps['send'] {
  let counter = 0;
  return async (messages, tools) => {
    const toolText = tools.map((t) => `- ${t.name} ${JSON.stringify((t.parameters as any).properties ?? {})}\n  ${t.description.replace(/\n/g, '\n  ')}`).join('\n');
    const plain: { role: 'system' | 'user' | 'assistant'; content: string }[] = [];
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content);
    if (tools.length > 0) system.push(`${instructions}\n\n${toolText}`);
    plain.push({ role: 'system', content: system.join('\n\n') });
    for (const m of messages) {
      if (m.role === 'system') continue;
      if (m.role === 'user') plain.push({ role: 'user', content: m.content });
      else if (m.role === 'assistant') {
        const call = m.toolCalls?.[0];
        plain.push({ role: 'assistant', content: call ? JSON.stringify({ action: call.name, args: call.arguments ?? {} }) : m.content });
      } else {
        plain.push({ role: 'user', content: `Résultat de ${m.name} : ${m.content}` });
      }
    }
    const { text, truncated } = await sendJson(plain);
    if (truncated) return { text: '', toolCalls: [], stop: 'length' };
    let obj: any = null;
    try { obj = JSON.parse(text); } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (m) { try { obj = JSON.parse(m[0]); } catch { obj = null; } }
    }
    if (obj && typeof obj.action === 'string' && obj.action) {
      const args = obj.args && typeof obj.args === 'object' && !Array.isArray(obj.args) ? obj.args : obj.args == null ? {} : null;
      return {
        text: '',
        toolCalls: [{ id: `json_${++counter}`, name: obj.action, arguments: args, rawArguments: JSON.stringify(obj.args ?? {}) }],
        stop: 'tool_calls',
      };
    }
    if (obj && typeof obj.answer === 'string') return { text: obj.answer, toolCalls: [], stop: 'end' };
    // Not the expected shape: take the text as the answer
    return { text, toolCalls: [], stop: 'end' };
  };
}

/** Sections of a prompt file: `## name` headings, text before the first one ignored */
/**
 * A call whose name carries its arguments, as some models write it
 * (Mistral: name `get({"id": "e4"})`): the tool name, and the arguments
 * of the name when the call has none of its own.
 */
export function callAsMeant(call: ToolCall): ToolCall {
  const m = /^\s*([a-z_]+)\s*\(([\s\S]*)\)\s*$/.exec(call.name);
  if (!m) return call;
  const own = call.arguments && Object.keys(call.arguments).length > 0 ? call.arguments : null;
  let fromName: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(m[2]!.trim() || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fromName = parsed;
  } catch { /* arguments of the name unreadable: those of the call, if any */ }
  const args = own ?? fromName;
  return { ...call, name: m[1]!, arguments: args, rawArguments: args ? JSON.stringify(args) : call.rawArguments };
}

export function parseSections(markdown: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of markdown.split(/^##\s+/m).slice(1)) {
    const nl = part.indexOf('\n');
    const name = part.slice(0, nl === -1 ? undefined : nl).trim();
    if (name) out[name] = part.slice(nl + 1).trim();
  }
  return out;
}
