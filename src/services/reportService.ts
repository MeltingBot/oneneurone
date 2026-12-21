// ─── Report Service ─────────────────────────────────────────
//
// Generate, regenerate, and verify investigation reports.
// Uses streaming for generation, non-streaming for verification.

import { getHostAPI } from '../hostAPI.ts';
import type { ReportSection } from 'zeroneurone-app/src/types/index.ts';
import { sendMessage, sendMessageNonStreaming, withTaskBudget, thinksInOutputBudget, ensureModelWindow, getInputCharBudget, CHARS_PER_TOKEN } from './synapseService.ts';
import { isRemoteEndpoint } from './endpointLocality.ts';
import type { LLMTask } from './synapseService.ts';
import { buildGraphContext, serializeContextWithin } from './contextBuilderService.ts';
import { buildReportMaterial, withoutShortIds } from './reportMaterial.ts';
import type { ToolSession } from './graphTools/session.ts';
import { getPrompt, loadPrompt, getServiceT } from './promptsLibrary.ts';
import { buildSanitizeMap, sanitizeGraphContext, sanitizeText, desanitizeText, withPseudonymNote } from './sanitizationService.ts';
import { buildContextSystemMessage, wrapReportContent } from './promptGuardService.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import type {
  ResponseLength,
  SynapseConfig,
  LLMMessage,
  ReportRegister,
  ReportTarget,
  GeneratedSection,
  VerificationWarning,
  SanitizeMap,
} from '../types/neurone.ts';

// ─── Register metadata ─────────────────────────────────────

const REGISTER_PROMPT_MAP: Record<ReportRegister, string> = {
  judicial: 'report-judicial',
  intelligence: 'report-intelligence',
  corporate: 'report-corporate',
  journalistic: 'report-journalistic',
  cert: 'report-cert',
};

const REGISTER_LABEL_KEYS: Record<ReportRegister, string> = {
  judicial: 'register_judicial',
  intelligence: 'register_intelligence',
  corporate: 'register_corporate',
  journalistic: 'register_journalistic',
  cert: 'register_cert',
};

export function getRegisterLabels(): Record<ReportRegister, string> {
  const t = getServiceT();
  const labels: Record<string, string> = {};
  for (const [key, i18nKey] of Object.entries(REGISTER_LABEL_KEYS)) {
    labels[key] = t(i18nKey);
  }
  return labels as Record<ReportRegister, string>;
}

// ─── Section parsing ────────────────────────────────────────

const HEADING = /^(?:\*\*)?(#{1,4})\s+(.+?)(?:\*\*)?\s*$/;

/**
 * Sections of a generated report. They follow the main heading level of the
 * text: deeper headings stay in their section's content as subheadings, and
 * a single "# Title" opening the text is not a section. When a model writes
 * every heading at one level, an empty section takes the ones after it as
 * its subsections, up to a "---" rule or the next empty section.
 */
export function parseSectionsFromMarkdown(markdown: string): { title: string; content: string }[] {
  const lines = markdown.split('\n');
  const levels = lines.map((l) => l.match(HEADING)?.[1]!.length ?? 0);
  const used = levels.filter((n) => n > 0);
  if (used.length === 0) return [];
  // A lone level-1 heading is the document title, not a section level
  const ones = used.filter((n) => n === 1).length;
  const sectionLevel = Math.min(...used.filter((n) => !(n === 1 && ones === 1)), 4);

  type Raw = { title: string; lines: string[]; ruleAfter: boolean };
  const raw: Raw[] = [];
  let current: Raw | null = null;
  lines.forEach((line, i) => {
    const level = levels[i]!;
    if (level === sectionLevel) {
      current = { title: line.match(HEADING)![2]!.replace(/\*\*/g, '').trim(), lines: [], ruleAfter: false };
      raw.push(current);
    } else if (level > 0 && level < sectionLevel) {
      // Document title: not kept
    } else if (current) {
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { current.ruleAfter = true; return; }
      // A deeper heading stays a subheading of the section
      current.lines.push(level > sectionLevel ? `### ${line.match(HEADING)![2]!.replace(/\*\*/g, '').trim()}` : line);
    }
  });

  const sections: { title: string; content: string }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const sec = raw[i]!;
    let content = sec.lines.join('\n').trim();
    // Empty section: its parts were written at the same level after it
    if (!content && !sec.ruleAfter) {
      const parts: string[] = [];
      while (i + 1 < raw.length) {
        const next = raw[i + 1]!;
        const nextContent = next.lines.join('\n').trim();
        if (!nextContent) break;
        parts.push(`### ${next.title}\n\n${nextContent}`);
        i++;
        if (next.ruleAfter) break;
      }
      content = parts.join('\n\n');
    }
    if (content) sections.push({ title: sec.title, content });
  }
  return sections;
}

// ─── Element link injection ─────────────────────────────────

export function injectElementLinks(content: string, elements: { id: string; label: string }[]): string {
  // Strip all LLM-generated [[...|...]] links — the LLM invents UUIDs that don't exist.
  // Keep only the label text, preserve surrounding bold markers.
  // In a table the model escapes the pipe ([[Label\|id]], as GFM asks): the backslash goes too
  let result = content.replace(/\[\[([^|\]]+?)\\*\|[^\]]+\]\]/g, '$1');

  // Sort by label length descending to match longer labels first
  const sorted = [...elements].sort((a, b) => b.label.length - a.label.length);

  for (const el of sorted) {
    const escaped = el.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // Pass 1: Replace **Label** with **[[Label|uuid]]** — preserve bold, add link inside
    const boldPattern = new RegExp(`\\*\\*${escaped}\\*\\*`, 'g');
    result = result.replace(boldPattern, `**[[${el.label}|${el.id}]]**`);
  }

  // Pass 2: For labels not yet linked, match plain text occurrences (word boundaries, min 3 chars)
  for (const el of sorted) {
    if (el.label.length < 3) continue;
    // Skip if already fully linked
    if (result.includes(`[[${el.label}|${el.id}]]`)) continue;

    const escaped = el.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Case-insensitive, whole-word match — avoid matching inside existing [[...]] links
    const plainPattern = new RegExp(`(?<!\\[\\[)\\b(${escaped})\\b(?![^\\[]*\\]\\])`, 'gi');
    let matched = false;
    result = result.replace(plainPattern, (_match, captured: string) => {
      if (matched) return captured; // Only link first occurrence
      matched = true;
      return `**[[${el.label}|${el.id}]]**`;
    });
  }

  return result;
}

// ─── Build context ──────────────────────────────────────────

/** Room kept for the report instructions, besides the other texts of the request. */
const REPORT_PROMPT_RESERVE = 15000;

/**
 * Data for a report task. The graph context when it fits the model window;
 * otherwise (large dossier) a compact material assembled by the code
 * (reportMaterial.ts), rather than a cut context the model would take as
 * complete. `session` is set in that case: the output's short ids are then
 * replaced by names (cleanOutput).
 * @param task sets the output budget, hence the room left for the data
 * @param otherChars texts sent besides the context (sections, report to check)
 * @param citedText text whose cited elements the material covers first
 */
async function buildContextForReport(
  dossierId: string,
  config: SynapseConfig,
  task: LLMTask,
  otherChars = 0,
  citedText?: string,
  /** Room kept besides, in material mode only (sections already written) */
  materialReserve = 0,
): Promise<{ contextJson: string; sanitizeMap: SanitizeMap | null; session: ToolSession | null }> {
  await ensureModelWindow(config);
  const isCompact = config.contextFormat === 'text';
  const fullContext = buildGraphContext(dossierId, 'query');

  const store = useNeuroneStore.getState();
  const shouldSanitize = isRemoteEndpoint(config) && store.sanitizationEnabled;

  let contextToSerialize = fullContext;
  let sanitizeMap: SanitizeMap | null = null;

  if (shouldSanitize) {
    sanitizeMap = buildSanitizeMap(fullContext, store.sanitizationMode);
    contextToSerialize = sanitizeGraphContext(fullContext, sanitizeMap);
  }

  // The context fits the model window, instructions and other texts included
  const budget = getInputCharBudget(config, task, REPORT_PROMPT_RESERVE + otherChars);
  const { text: contextJson, trim } = serializeContextWithin(
    contextToSerialize,
    config.contextFormat,
    { ...(isCompact && { fullContext: contextToSerialize }), profile: 'report' },
    budget,
  );

  if (trim) {
    store.setContextTrim('report', null);
    const material = buildReportMaterial({
      dossierId,
      task: task === 'verification' ? 'verification' : task === 'section' ? 'section' : 'report',
      citedText,
      budgetChars: budget - materialReserve,
      sanitizeMap,
    });
    return { contextJson: material.text, sanitizeMap, session: material.session };
  }

  store.setContextTrim('report', trim);
  return { contextJson, sanitizeMap, session: null };
}

/**
 * Elements the report may link its names to. With a material (large
 * dossier), only those the model was given: a name it wrote then points to
 * the element it read about, not to a namesake elsewhere in the dossier.
 */
function linkableElements(session: ToolSession | null): { id: string; label: string }[] {
  const elements: any[] = getHostAPI().stores.useDossierStore.getState().elements;
  const shown = session ? new Set(session.issued().values()) : null;
  return elements
    .filter((e) => !shown || shown.has(e.id))
    .map((e) => ({ id: e.id, label: e.label }));
}

/** Text of the report being written (its sections), to find the elements it already cites */
function currentReportText(): string {
  return (getHostAPI().stores.useReportStore.getState().currentReport?.sections ?? [])
    .map((x: any) => `${x.title ?? ''}\n${x.content ?? ''}`).join('\n');
}

/** Report output back to the analyst: real names, no short ids from the material */
function cleanOutput(text: string, sanitizeMap: SanitizeMap | null, session: ToolSession | null): string {
  const clear = sanitizeMap ? desanitizeText(text, sanitizeMap) : text;
  if (!session) return clear;
  // Ids the material never gave (invented) go, with their brackets
  return withoutShortIds(clear, session).replace(/[ \t]?(?:\[\(?|\(\[?)`?e\d{1,5}`?(?:\)\]?|\]\)?)/g, '');
}

/**
 * What a full report generation sends when the dossier is too large for the
 * context (the material, pseudonymized as sent); null when the usual context
 * goes (its own preview).
 */
export async function reportMaterialPreview(
  config: SynapseConfig,
  dossierId: string,
  target: ReportTarget,
  instructions?: string,
): Promise<{ text: string; requests: number; tokenTotal: number } | null> {
  const existing = currentReportText();
  const sections = sectionsToWrite(config, target);
  const { contextJson, session } = await buildContextForReport(dossierId, config, 'report',
    instructions?.length ?? 0, `${existing}\n${instructions ?? ''}`, sections.length > 1 ? PREVIOUS_SECTIONS_CHARS : 0);
  if (!session) return null;
  // One request per section, each with the material, the instructions and the sections before it
  if (sections.length <= 1) return { text: contextJson, requests: 1, tokenTotal: Math.round(contextJson.length / CHARS_PER_TOKEN) };
  const perRequest = contextJson.length + buildReportSystemPrompt(target, null, instructions).length
    + loadPrompt('report-section-large').length;
  // Sections already written grow from one request to the next, within their room
  let previous = 0;
  for (let k = 1; k < sections.length; k++) previous += Math.min(PREVIOUS_SECTIONS_CHARS, k * 1500);
  return {
    text: contextJson,
    requests: sections.length,
    tokenTotal: Math.round((perRequest * sections.length + previous) / CHARS_PER_TOKEN),
  };
}

// ─── Section by section (large dossiers) ────────────────────

/** A section-by-section report stopped midway: the sections written before it */
export class PartialReportError extends Error {
  readonly sections: GeneratedSection[];
  readonly reason: unknown;
  constructor(sections: GeneratedSection[], reason: unknown) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'PartialReportError';
    this.sections = sections;
    this.reason = reason;
  }
}

/** Room for the sections already written, sent with each section */
const PREVIOUS_SECTIONS_CHARS = 8000;

/**
 * Sections of the report, read from the register's prompt (its numbered
 * `## Title` lines) or from the headings of the analyst's template. Empty:
 * the report is written in one request.
 */
function reportSkeleton(target: ReportTarget): { title: string; description: string }[] {
  if (typeof target === 'string') {
    return [...getPrompt(REGISTER_PROMPT_MAP[target])
      .matchAll(/^\s*\d+\.\s*`##\s+([^`]+)`\s*(?:[—–-]\s*(.*))?$/gm)]
      .map((m) => ({ title: m[1]!.trim(), description: (m[2] ?? '').trim() }));
  }
  return [...target.prompt.matchAll(/^##\s+(.+)$/gm)]
    .map((m) => ({ title: m[1]!.trim(), description: '' }));
}

/**
 * The sections to write one request each on a large dossier, or none when
 * the report fits one answer: a capped length (short, standard) does, and
 * the material then goes once instead of once per section.
 */
function sectionsToWrite(config: SynapseConfig, target: ReportTarget): { title: string; description: string }[] {
  const words = REPORT_WORDS[useNeuroneStore.getState().reportLength];
  const outputBudget = withTaskBudget(config, 'report').maxTokens ?? 4096;
  if (words != null && words * 4 <= outputBudget) return [];
  return reportSkeleton(target);
}

/** Sections already written, shortened to fit their room */
function previousSectionsText(done: string[]): string {
  if (done.length === 0) return '(aucune)';
  const each = Math.floor(PREVIOUS_SECTIONS_CHARS / done.length);
  return done.map((t) => (t.length > each ? `${t.slice(0, each).replace(/\s+\S*$/, '')} […]` : t)).join('\n\n');
}

/**
 * Passes a section's stream on, making sure it starts with a `## ` heading:
 * the model's own (translated) when it writes one, the skeleton's otherwise.
 */
function headedStream(title: string, onChunk: (chunk: string) => void) {
  let head = '';
  let started = false;
  const start = () => {
    started = true;
    const trimmed = head.replace(/^\s+/, '');
    const m = /^#{1,6}[ \t]+([^\n]*)\n?/.exec(trimmed);
    onChunk(m ? `## ${m[1]!.trim()}\n\n${trimmed.slice(m[0].length).replace(/^\s+/, '')}` : `## ${title}\n\n${trimmed}`);
  };
  return {
    push(chunk: string) {
      if (started) { onChunk(chunk); return; }
      head += chunk;
      if (/\S[^\n]*\n/.test(head) || head.length > 400) start();
    },
    end() { if (!started) start(); },
  };
}

/**
 * A register prompt without its numbered list of sections (the lines the
 * skeleton is read from), and without a heading left with nothing under it.
 */
function withoutSectionList(prompt: string): string {
  const stripped = prompt.replace(/^\s*\d+\.\s*`##\s+[^`]+`.*\n?/gm, '');
  return stripped.replace(/^(#{2,6})[^\n]*\n(?:[ \t]*\n)*(?=#{1,6}\s|(?![\s\S]))/gm, (m, hashes: string, offset: number, all: string) => {
    // Keep a heading followed by a heading of a deeper level (its own subsections)
    const next = /^(#{1,6})\s/.exec(all.slice(offset + m.length));
    return next && next[1]!.length > hashes.length ? m : '';
  });
}

/** A heading's text, compared loosely: case, accents and punctuation aside */
const looseTitle = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Where the section titled `title` starts in an answer (its heading line),
 * or null while no complete heading matches it.
 */
function headingFor(text: string, title: string): number | null {
  const want = looseTitle(title);
  let pos = 0;
  for (const line of text.split('\n')) {
    const complete = pos + line.length < text.length;
    const m = /^#{1,6}\s+(.+)$/.exec(line);
    if (m && complete) {
      const got = looseTitle(m[1]!.replace(/^\d+[.)]\s*/, ''));
      if (got && (got === want || (got.length >= 4 && want.includes(got)) || (want.length >= 4 && got.includes(want)))) return pos;
    }
    pos += line.length + 1;
  }
  return null;
}

/**
 * Where a next section starts in a section's answer: a heading of level 1
 * or 2 after some text. Headings before any text (a title, then the
 * section's own heading) belong to the section. -1 when none.
 */
function nextSectionAt(text: string): number {
  let seenText = false;
  let pos = 0;
  for (const line of text.split('\n')) {
    // A line still being streamed is not judged yet
    const complete = pos + line.length < text.length;
    if (/^#{1,2}\s+\S/.test(line)) {
      if (seenText && complete) return pos;
    } else if (line.trim() !== '' && complete) {
      seenText = true;
    }
    pos += line.length + 1;
  }
  return -1;
}

async function generateReportBySection(
  config: SynapseConfig,
  target: ReportTarget,
  sections: { title: string; description: string }[],
  material: { contextJson: string; sanitizeMap: SanitizeMap | null; session: ToolSession },
  onChunk: (chunk: string) => void,
  signal?: AbortSignal,
  instructions?: string,
): Promise<{ full: string; error: unknown }> {
  const { contextJson, sanitizeMap, session } = material;
  // A register's list of sections would have the model write them all: each
  // request names its own section instead. (A custom template is the
  // analyst's text and stays whole; the cut below then applies.)
  const length = reportLengthPrompt(sections.length);
  const base = typeof target === 'string'
    ? withoutSectionList(buildReportSystemPrompt(target, sanitizeMap, instructions, length.prompt))
    : buildReportSystemPrompt(target, sanitizeMap, instructions, length.prompt);
  const sanitize = (t: string) => (sanitizeMap ? sanitizeText(t, sanitizeMap) : t);
  const t = getServiceT();
  const done: string[] = [];
  let full = '';

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i]!;
    try {
      // Stopped before this section's request (the next one listens too late)
      signal?.throwIfAborted();
      const sectionPrompt = fillPlaceholder(fillPlaceholder(fillPlaceholder(
        getPrompt('report-section-large', {
          SECTION_NUMBER: String(i + 1),
          SECTION_COUNT: String(sections.length),
        }),
        'SECTION_TITLE', sanitize(sec.title)),
        'SECTION_DESCRIPTION', sec.description ? ` (${sanitize(sec.description)}).` : '.'),
        'PREVIOUS', sanitize(previousSectionsText(done)));

      // The material comes first and is the same for every section (prompt cache)
      const messages: LLMMessage[] = [
        buildContextSystemMessage(contextJson),
        { role: 'system', content: `${base}\n\n${sectionPrompt}` },
        { role: 'user', content: t('report_user_generate') },
      ];
      if (i > 0) onChunk('\n\n');
      const stream = headedStream(sec.title, onChunk);
      // Some models write the whole report again whatever the instruction:
      // the answer stops where a next section starts, and what precedes is kept
      const local = new AbortController();
      const stopWithParent = () => local.abort();
      signal?.addEventListener('abort', stopWithParent);
      // A custom template's titles are the analyst's own, which the model
      // usually keeps: its answer may restart from the first section, and the
      // section asked for is then found by its title
      const wanted = typeof target === 'string' ? null : sec.title;
      let received = '';
      let startAt: number | null = wanted ? null : 0;
      let shown = 0;
      let cut: string | null = null;
      const push = (c: string) => {
        if (cut !== null) return;
        received += c;
        if (startAt === null) {
          startAt = headingFor(received, wanted!);
          if (startAt === null) return;
        }
        const part = received.slice(startAt);
        const at = nextSectionAt(part);
        if (at >= 0) {
          cut = part.slice(0, at);
          stream.push(cut.slice(shown));
          shown = cut.length;
          local.abort();
          return;
        }
        // A heading line still arriving is held back until it can be judged
        const lastLine = part.lastIndexOf('\n') + 1;
        const upTo = /^#/.test(part.slice(lastLine)) ? lastLine : part.length;
        if (upTo > shown) { stream.push(part.slice(shown, upTo)); shown = upTo; }
      };
      let raw: string;
      try {
        await sendMessage(withLengthBudget(config, length.words), messages, push, local.signal);
      } catch (err) {
        if (cut === null || signal?.aborted) throw err;
      } finally {
        signal?.removeEventListener('abort', stopWithParent);
      }
      if (cut !== null) {
        raw = cut;
      } else if (startAt !== null) {
        raw = received.slice(startAt);
        if (raw.length > shown) stream.push(raw.slice(shown));
      } else {
        // No heading matches the section asked for: its first section
        const at = nextSectionAt(received);
        raw = at >= 0 ? received.slice(0, at) : received;
        stream.push(raw);
      }
      stream.end();
      const text = cleanOutput(raw, sanitizeMap, session).trim();
      const headed = /^#{1,6}\s/.test(text) ? text.replace(/^#{1,6}\s+/, '## ') : `## ${sec.title}\n\n${text}`;
      done.push(headed);
      full += (full ? '\n\n' : '') + headed;
    } catch (err) {
      // Sections already written are kept: the caller offers them
      return { full, error: err };
    }
  }
  return { full, error: null };
}

// ─── System prompt assembly ─────────────────────────────────

/**
 * Replace a {{KEY}} placeholder with analyst-provided text.
 * Function replacement keeps `$&`-style sequences literal.
 */
function fillPlaceholder(template: string, key: string, value: string): string {
  return template.replaceAll(`{{${key}}}`, () => value);
}

/**
 * Build the instruction system prompt for a native register or a custom
 * template, optionally extended with one-shot analyst instructions.
 * The graph context lives in a separate, cacheable system block
 * (buildContextSystemMessage) placed BEFORE this one.
 * Native register prompts are never exposed nor mixed into custom templates.
 */
/** Most words of a whole report, per chosen length: a ceiling, the register's own rule applies below it ('detailed': none) */
const REPORT_WORDS: Record<ResponseLength, number | null> = { short: 800, standard: 2000, detailed: null };

/**
 * The chosen length, for the whole report or for one of its `sections`
 * sections (the target is shared between them).
 */
function reportLengthPrompt(sections = 1): { prompt: string; words: number | null } {
  const level = useNeuroneStore.getState().reportLength;
  const total = REPORT_WORDS[level];
  const words = total == null ? null : Math.max(100, Math.round(total / sections / 10) * 10);
  const prompt = getPrompt(`report-length-${level}`, {
    WORDS: words == null ? '' : String(words),
    SCOPE: sections > 1 ? 'pour cette section' : 'pour le rapport entier',
  });
  return { prompt, words };
}

/** Output budget fitted to a length target (models that think in it keep theirs:
 *  Claude 5+ thinks before writing, and a cap sized for the words alone cuts the answer) */
function withLengthBudget(config: SynapseConfig, words: number | null): SynapseConfig {
  const base = withTaskBudget(config, 'report');
  if (words == null || config.provider === 'openai' || thinksInOutputBudget(config)) return base;
  const cap = Math.max(1500, words * 4);
  return { ...base, maxTokens: Math.min(base.maxTokens ?? cap, cap) };
}

function buildReportSystemPrompt(
  target: ReportTarget,
  sanitizeMap: SanitizeMap | null,
  instructions?: string,
  length?: string,
): string {
  let systemPrompt: string;

  if (typeof target === 'string') {
    systemPrompt = getPrompt(REGISTER_PROMPT_MAP[target]);
  } else {
    // Custom template: fixed frame (factuality/format/security rules) + analyst prompt.
    // The analyst text is inserted AFTER frame interpolation so its own {{...}}
    // tokens stay literal — graph data is always provided by the context block.
    const frame = getPrompt('report-custom');
    const analystPrompt = sanitizeMap ? sanitizeText(target.prompt, sanitizeMap) : target.prompt;
    systemPrompt = fillPlaceholder(frame, 'ANALYST_TEMPLATE', analystPrompt);
  }

  // The chosen length; the analyst's own instructions come after and prevail
  if (length) systemPrompt += '\n\n' + length;

  const trimmed = instructions?.trim();
  if (trimmed) {
    const safe = sanitizeMap ? sanitizeText(trimmed, sanitizeMap) : trimmed;
    systemPrompt += '\n\n' + fillPlaceholder(loadPrompt('report-consignes'), 'INSTRUCTIONS', safe);
  }

  return withPseudonymNote(systemPrompt, sanitizeMap);
}

// ─── Generate full report ───────────────────────────────────

export async function generateReport(
  config: SynapseConfig,
  dossierId: string,
  target: ReportTarget,
  onChunk: (chunk: string) => void,
  signal?: AbortSignal,
  instructions?: string,
): Promise<GeneratedSection[]> {
  // On a large dossier, what the current report and the instructions cite comes first in the material
  const existing = currentReportText();
  const skeleton = sectionsToWrite(config, target);
  const { contextJson, sanitizeMap, session } = await buildContextForReport(dossierId, config, 'report',
    instructions?.length ?? 0, `${existing}\n${instructions ?? ''}`, skeleton.length > 1 ? PREVIOUS_SECTIONS_CHARS : 0);

  // Large dossier: one request per section, so each gets a full output budget
  if (session && skeleton.length > 1) {
    const { full, error } = await generateReportBySection(config, target, skeleton,
      { contextJson, sanitizeMap, session }, onChunk, signal, instructions);
    const elMap = linkableElements(session);
    const sections = parseSectionsFromMarkdown(full).map((s) => ({
      title: s.title,
      content: s.content,
      processed: injectElementLinks(s.content, elMap),
    }));
    if (error) {
      if (sections.length === 0) throw error;
      throw new PartialReportError(sections, error);
    }
    return sections;
  }

  const length = reportLengthPrompt();
  const systemPrompt = buildReportSystemPrompt(target, sanitizeMap, instructions, length.prompt);

  const t = getServiceT();
  const messages: LLMMessage[] = [
    buildContextSystemMessage(contextJson),
    { role: 'system', content: systemPrompt },
    { role: 'user', content: t('report_user_generate') },
  ];

  const rawContent = await sendMessage(withLengthBudget(config, length.words), messages, onChunk, signal);
  const fullContent = cleanOutput(rawContent, sanitizeMap, session);

  // Parse sections and inject element links
  const elMap = linkableElements(session);
  const rawSections = parseSectionsFromMarkdown(fullContent);

  return rawSections.map((s) => ({
    title: s.title,
    content: s.content,
    processed: injectElementLinks(s.content, elMap),
  }));
}

// ─── Regenerate one section ─────────────────────────────────

export async function regenerateSection(
  config: SynapseConfig,
  dossierId: string,
  section: ReportSection,
  otherSections: ReportSection[],
  onChunk: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const sectionsChars = [section, ...otherSections]
    .reduce((n, s) => n + s.title.length + s.content.length + 8, 0);
  const { contextJson, sanitizeMap, session } = await buildContextForReport(dossierId, config, 'section', sectionsChars,
    [section, ...otherSections].map((x) => `${x.title}\n${x.content}`).join('\n'));

  let otherSectionsText = otherSections
    .map((s) => `## ${s.title}\n\n${s.content}`)
    .join('\n\n');
  let sectionTitle = section.title;
  let sectionContent = section.content;

  if (sanitizeMap) {
    otherSectionsText = sanitizeText(otherSectionsText, sanitizeMap);
    sectionTitle = sanitizeText(sectionTitle, sanitizeMap);
    sectionContent = sanitizeText(sectionContent, sanitizeMap);
  }

  const systemPrompt = getPrompt('report-section-regen', {
    OTHER_SECTIONS: otherSectionsText,
    SECTION_TITLE: sectionTitle,
    SECTION_CONTENT: sectionContent,
  });

  const t = getServiceT();
  const messages: LLMMessage[] = [
    buildContextSystemMessage(contextJson),
    { role: 'system', content: withPseudonymNote(systemPrompt, sanitizeMap) },
    { role: 'user', content: t('report_user_regenerate', { title: sectionTitle }) },
  ];

  const rawContent = await sendMessage(withTaskBudget(config, 'section'), messages, onChunk, signal);
  const fullContent = cleanOutput(rawContent, sanitizeMap, session);

  // Inject element links
  const elMap = linkableElements(session);
  return injectElementLinks(fullContent, elMap);
}

// ─── Verify report ──────────────────────────────────────────

export async function verifyReport(
  config: SynapseConfig,
  dossierId: string,
  sections: ReportSection[],
  signal?: AbortSignal,
): Promise<VerificationWarning[]> {
  const reportChars = sections.reduce((n, s) => n + s.title.length + s.content.length + 8, 0);
  const { contextJson, sanitizeMap, session } = await buildContextForReport(dossierId, config, 'verification', reportChars,
    sections.map((x) => `${x.title}\n${x.content}`).join('\n'));

  let reportContent = sections
    .map((s) => `## ${s.title}\n\n${s.content}`)
    .join('\n\n');

  if (sanitizeMap) {
    reportContent = sanitizeText(reportContent, sanitizeMap);
  }

  const systemPrompt = getPrompt('report-verify', {
    REPORT_CONTENT: wrapReportContent(reportContent),
  });

  const t = getServiceT();
  const messages: LLMMessage[] = [
    buildContextSystemMessage(contextJson),
    { role: 'system', content: withPseudonymNote(systemPrompt, sanitizeMap) },
    { role: 'user', content: t('report_user_verify') },
  ];

  const response = await sendMessageNonStreaming(
    withTaskBudget(config, 'verification'),
    messages,
    signal,
    config.provider !== 'anthropic', // jsonMode for non-Anthropic
  );

  let warnings = parseVerificationResponse(response);
  if (sanitizeMap || session) {
    warnings = warnings.map((w) => ({
      ...w,
      message: cleanOutput(w.message, sanitizeMap, session),
      section: cleanOutput(w.section, sanitizeMap, session),
      ...(w.suggestion && { suggestion: cleanOutput(w.suggestion, sanitizeMap, session) }),
    }));
  }
  return warnings;
}

// ─── Parse verification JSON ────────────────────────────────

function parseVerificationResponse(response: string): VerificationWarning[] {
  const trimmed = response.trim();

  // Try direct parse
  try {
    const parsed = JSON.parse(trimmed) as { warnings?: VerificationWarning[] };
    return parsed.warnings ?? [];
  } catch { /* continue */ }

  // Try extracting from code block
  const codeBlock = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
  if (codeBlock) {
    try {
      const parsed = JSON.parse(codeBlock[1]!) as { warnings?: VerificationWarning[] };
      return parsed.warnings ?? [];
    } catch { /* continue */ }
  }

  // Try finding first { ... }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as { warnings?: VerificationWarning[] };
      return parsed.warnings ?? [];
    } catch { /* continue */ }
  }

  const t = getServiceT();
  return [{ severity: 'warning', section: '-', message: t('report_parse_error') }];
}

// ─── Insert sections into ZN report ─────────────────────────

export async function insertSectionsToReport(
  sections: GeneratedSection[],
): Promise<void> {
  const store = getHostAPI().stores.useReportStore.getState();
  const existing = store.currentReport?.sections ?? [];

  for (const section of sections) {
    // Match existing section by title → update instead of duplicate
    const match = existing.find(
      (s: any) => s.title.toLowerCase().trim() === section.title.toLowerCase().trim(),
    );
    if (match) {
      await store.updateSection(match.id, { content: section.processed });
    } else {
      const newSection = await store.addSection(section.title);
      if (newSection) {
        await store.updateSection(newSection.id, { content: section.processed });
      }
    }
  }
}
