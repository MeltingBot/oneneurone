import { useState, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { useQueryScope } from '../hooks/useQueryScope.ts';
import { Send, Square, Plus, Trash2, ChevronDown, Link, Unlink, Lightbulb, SlidersHorizontal, X, AlignLeft } from 'lucide-react';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import { DialogueMessage } from './DialogueMessage.tsx';
import { sendMessage, withTaskBudget, ensureModelWindow, getInputCharBudget, getModelWindow, CHARS_PER_TOKEN } from '../services/synapseService.ts';
import { isRemoteEndpoint } from '../services/endpointLocality.ts';
import { ContextPreview } from './ContextPreview.tsx';
import { askWithTools, toolModePreview, forgetToolConversation, readyLake } from '../services/graphDialogueService.ts';
import { getHostAPI } from '../hostAPI.ts';
import { DOSSIER_LAKE_ID, splitKey } from '../services/graphTools/lakeTools.ts';
import {
  buildGraphContext,
  buildScopedContext,
  serializeContextWithin,
  MAX_READABLE_CHARS,
} from '../services/contextBuilderService.ts';
import { getPrompt, loadPrompt } from '../services/promptsLibrary.ts';
import { buildContextSystemMessage, sanitizeResponse } from '../services/promptGuardService.ts';
import {
  buildSanitizeMap,
  sanitizeGraphContext,
  sanitizeText,
  desanitizeText,
  withPseudonymNote,
} from '../services/sanitizationService.ts';
import { LAKE_LINK_PREFIX, type ConversationMessage, type LakeSelection, type LLMMessage, type GraphContext, type SanitizeMap, type ResponseLength } from '../types/neurone.ts';

const RESPONSE_LENGTHS: ResponseLength[] = ['short', 'standard', 'detailed'];

// ─── Thinking dots animation ─────────────────────────────────

function ThinkingDots() {
  return (
    <span className="inline-flex items-center gap-0.5">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-1.5 h-1.5 rounded-full bg-text-tertiary"
          style={{
            animation: 'neurone-dot 1.4s ease-in-out infinite',
            animationDelay: `${i * 0.2}s`,
          }}
        />
      ))}
      <style>{`
        @keyframes neurone-dot {
          0%, 80%, 100% { opacity: 0.3; transform: scale(0.8); }
          40% { opacity: 1; transform: scale(1); }
        }
      `}</style>
    </span>
  );
}

interface DialogueChatProps {
  dossierId: string;
}

export function DialogueChat({ dossierId }: DialogueChatProps) {
  const { t } = useTranslation('neurone');
  const { stores, generateUUID } = getHostAPI();
  const { useDossierStore, useSelectionStore, useViewStore } = stores;
  const messages = useNeuroneStore((s) => s.messages);
  const synapseConfig = useNeuroneStore((s) => s.synapseConfig);
  const isStreaming = useNeuroneStore((s) => s.isStreaming);
  const setIsStreaming = useNeuroneStore((s) => s.setIsStreaming);
  const streamingContent = useNeuroneStore((s) => s.streamingContent);
  const appendStreamingContent = useNeuroneStore(
    (s) => s.appendStreamingContent,
  );
  const clearStreamingContent = useNeuroneStore((s) => s.clearStreamingContent);
  const addMessage = useNeuroneStore((s) => s.addMessage);
  const pendingPrompt = useNeuroneStore((s) => s.pendingPrompt);
  const setPendingPrompt = useNeuroneStore((s) => s.setPendingPrompt);
  const entityLinksEnabled = useNeuroneStore((s) => s.entityLinksEnabled);
  const toolLogVisible = useNeuroneStore((s) => s.toolLogVisible);
  const toggleEntityLinks = useNeuroneStore((s) => s.toggleEntityLinks);
  const sanitizationEnabled = useNeuroneStore((s) => s.sanitizationEnabled);
  const sanitizationMode = useNeuroneStore((s) => s.sanitizationMode);
  const hypothesisMode = useNeuroneStore((s) => s.hypothesisMode);
  const setHypothesisMode = useNeuroneStore((s) => s.setHypothesisMode);
  const responseLength = useNeuroneStore((s) => s.responseLength);
  const setResponseLength = useNeuroneStore((s) => s.setResponseLength);
  const dialogueInstructions = useNeuroneStore((s) => s.dialogueInstructions);
  const saveDialogueInstructions = useNeuroneStore((s) => s.saveDialogueInstructions);
  const [showInstructions, setShowInstructions] = useState(false);
  const [draftInstructions, setDraftInstructions] = useState('');
  const transformersStatus = useNeuroneStore((s) => s.transformersStatus);
  const transformersProgress = useNeuroneStore((s) => s.transformersProgress);
  const transformersProgressText = useNeuroneStore((s) => s.transformersProgressText);
  const elements = useDossierStore((s: any) => s.elements);

  // Build map: lowercase label → element ID (for auto-linking bold text)
  // Also adds unique individual words (>= 4 chars) so "Lemaire" → "Marc Lemaire"
  const entityMap = useMemo(() => {
    const map = new Map<string, string>();
    // Full labels first
    for (const el of elements) {
      map.set(el.label.toLowerCase(), el.id);
    }
    // Individual words: count occurrences across all labels, add only unique ones
    const wordCount = new Map<string, { id: string; count: number }>();
    for (const el of elements) {
      const words = el.label.toLowerCase().split(/\s+/);
      if (words.length < 2) continue; // single-word labels already in map
      for (const word of words) {
        if (word.length < 4) continue;
        const entry = wordCount.get(word);
        if (entry) {
          entry.count++;
        } else {
          wordCount.set(word, { id: el.id, count: 1 });
        }
      }
    }
    for (const [word, { id, count }] of wordCount) {
      if (count === 1 && !map.has(word)) {
        map.set(word, id);
      }
    }
    return map;
  }, [elements]);

  const handleEntityClick = (elementId: string, _label: string) => {
    // A DataLake row: shown in its DataLake's views (the dossier's or a referential)
    if (elementId.startsWith(LAKE_LINK_PREFIX)) {
      const { lakeId, rowId } = splitKey(elementId.slice(LAKE_LINK_PREFIX.length));
      void getHostAPI().datalake?.show?.(dossierId, { element: rowId, referential: lakeId === DOSSIER_LAKE_ID ? null : lakeId })
        .catch((e: unknown) => console.warn('[OneNeurone] datalake.show', e));
      return;
    }
    const el = elements.find((e: any) => e.id === elementId);
    if (!el) return;

    const { selectElement, clearSelection } = useSelectionStore.getState();
    const { requestViewportChange, setDisplayMode, displayMode } = useViewStore.getState();

    if (displayMode !== 'canvas') {
      setDisplayMode('canvas');
    }

    clearSelection();
    selectElement(el.id);

    // Center viewport on element
    const pos = el.position;
    if (pos) {
      const zoom = 1.0;
      const canvasWidth = window.innerWidth - 350;
      const canvasHeight = window.innerHeight;
      setTimeout(() => {
        requestViewportChange({
          x: -pos.x * zoom + canvasWidth / 2,
          y: -pos.y * zoom + canvasHeight / 2,
          zoom,
        });
      }, 50);
    }
  };

  const [input, setInput] = useState('');
  const [contextPreviewData, setContextPreviewData] = useState<{
    context: GraphContext;
    llmMessages: LLMMessage[];
  } | null>(null);
  // Tool mode (context too large for the model): question awaiting the privacy preview
  // Tool mode also when the dossier has a DataLake ready (`lake`: its rows go as they are, said in the preview)
  const [toolPreview, setToolPreview] = useState<{ question: string; frame: string; lake: boolean } | null>(null);
  const toolPreviewData = useMemo(
    () => (toolPreview && synapseConfig
      ? toolModePreview({
        dossierId,
        conversationId: useNeuroneStore.getState().currentConversationId ?? dossierId,
        config: synapseConfig,
        question: toolPreview.question,
        instructions: useNeuroneStore.getState().dialogueInstructions,
      })
      : null),
    [toolPreview, synapseConfig, dossierId],
  );
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const deductionContextRef = useRef<string | null>(null);
  const sanitizeMapRef = useRef<SanitizeMap | null>(null);

  // Auto-scroll on new messages / streaming
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingContent]);

  // Handle pending prompt from context menu / impulses
  useEffect(() => {
    if (pendingPrompt) {
      setInput(pendingPrompt);
      setPendingPrompt(null);
      // Capture hidden deduction context (from impulses) — will be injected in LLM call only
      const deductionCtx = useNeuroneStore.getState().pendingDeductionContext;
      deductionContextRef.current = deductionCtx;
      if (deductionCtx) {
        useNeuroneStore.getState().setPendingDeductionContext(null);
      }
    }
  }, [pendingPrompt, setPendingPrompt]);

  const executeSend = async (llmMessages: LLMMessage[]) => {
    if (!synapseConfig) return;
    setIsStreaming(true);
    clearStreamingContent();
    try {
      abortRef.current = new AbortController();
      const rawContent = await sendMessage(
        withTaskBudget(synapseConfig, 'dialogue'),
        llmMessages,
        (chunk) => appendStreamingContent(chunk),
        abortRef.current.signal,
      );
      const desanitized = sanitizeMapRef.current
        ? desanitizeText(rawContent, sanitizeMapRef.current)
        : rawContent;
      sanitizeMapRef.current = null;
      // Strip any internal tag names the LLM may have leaked
      const fullContent = sanitizeResponse(desanitized);
      const assistantMessage: ConversationMessage = {
        id: generateUUID(),
        role: 'assistant',
        content: fullContent,
        timestamp: new Date(),
      };
      addMessage(assistantMessage);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (err.name !== 'AbortError') {
        const errorMessage: ConversationMessage = {
          id: generateUUID(),
          role: 'assistant',
          content: `${t('error')}: ${err.message}`,
          timestamp: new Date(),
        };
        addMessage(errorMessage);
      }
    } finally {
      setIsStreaming(false);
      clearStreamingContent();
    }
  };

  /** Large dossier: the model reads it through the graph tools (see graphDialogueService) */
  const executeToolSend = async (question: string, frame: string) => {
    if (!synapseConfig) return;
    setIsStreaming(true);
    clearStreamingContent();
    try {
      abortRef.current = new AbortController();
      const answer = await askWithTools({
        dossierId,
        conversationId: useNeuroneStore.getState().currentConversationId ?? dossierId,
        question,
        frame,
        config: synapseConfig,
        instructions: useNeuroneStore.getState().dialogueInstructions,
        // No step-by-step text: the usual waiting indicator stays until the
        // answer (the tool log, when enabled, gives the detail afterwards)
        signal: abortRef.current.signal,
      });
      const { result } = answer;
      const content = result.kind === 'answer'
        ? sanitizeResponse(answer.content)
        : t(`tools_failure_${result.failure?.code ?? 'empty'}`);
      addMessage({
        id: generateUUID(),
        role: 'assistant',
        content,
        timestamp: new Date(),
        ...(answer.toolLog.length > 0 && { toolLog: answer.toolLog }),
        ...(answer.unverifiedRefs.length > 0 && { unverifiedRefs: answer.unverifiedRefs }),
        ...(answer.showIds.length > 0 && { showIds: answer.showIds }),
        ...(answer.lakeLinks.length > 0 && { lakeLinks: answer.lakeLinks }),
        ...(answer.lakeSelections.length > 0 && { lakeSelections: answer.lakeSelections }),
        toolInfo: answer.info,
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (err.name !== 'AbortError') {
        addMessage({ id: generateUUID(), role: 'assistant', content: `${t('error')}: ${err.message}`, timestamp: new Date() });
      }
    } finally {
      setIsStreaming(false);
      clearStreamingContent();
    }
  };

  /** Select in its DataLake the rows an answer cites and its query's answer (ZN opens the query past 500 rows) */
  const handleSelectLake = (sel: LakeSelection) => {
    const select = getHostAPI().datalake?.select;
    if (!select) return;
    void select(dossierId, { referential: sel.lake === DOSSIER_LAKE_ID ? null : sel.lake, ids: sel.ids, ...(sel.query && { query: sel.query }) })
      .then((r) => { if (r.status === 'invalid' || r.status === 'refused') console.warn('[OneNeurone] datalake.select', r); })
      .catch((e: unknown) => console.warn('[OneNeurone] datalake.select', e));
  };

  /** Select on the canvas the elements an answer proposes */
  const handleShowElements = (ids: string[]) => {
    const present = new Set(elements.map((e: any) => e.id));
    const kept = ids.filter((id) => present.has(id));
    if (kept.length === 0) return;
    const { displayMode, setDisplayMode } = useViewStore.getState();
    if (displayMode !== 'canvas') setDisplayMode('canvas');
    useSelectionStore.getState().selectElements(kept);
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || !synapseConfig || isStreaming) return;

    // Add user message
    const userMessage: ConversationMessage = {
      id: generateUUID(),
      role: 'user',
      content: text,
      timestamp: new Date(),
    };
    addMessage(userMessage);
    setInput('');

    // Build graph context — scoped for small/browser models, full for cloud (json)
    const isCompact = synapseConfig.contextFormat !== 'json';
    // A ZN query filter applied on the canvas limits the context to what it keeps
    const fullContext = buildGraphContext(dossierId, 'query');
    const graphContext = isCompact
      ? buildScopedContext(dossierId, text, 'query')
      : fullContext;

    // Sanitize for cloud providers if enabled
    const isCloud = isRemoteEndpoint(synapseConfig);
    let contextToSerialize = graphContext;
    let fullContextForIndex: GraphContext | undefined = isCompact ? fullContext : undefined;

    if (isCloud && sanitizationEnabled) {
      const map = buildSanitizeMap(graphContext, sanitizationMode);
      sanitizeMapRef.current = map;
      contextToSerialize = sanitizeGraphContext(graphContext, map);
      if (fullContextForIndex) {
        fullContextForIndex = sanitizeGraphContext(fullContext, map);
      }
    } else {
      sanitizeMapRef.current = null;
    }

    // Force 'browser' format for transformersjs — small models need ultra-compact context
    const effectiveFormat = synapseConfig.provider === 'transformersjs'
      ? 'browser' as const
      : synapseConfig.contextFormat;

    // The context fits the model window, with the instructions and the
    // recent history (12 messages, see below)
    await ensureModelWindow(synapseConfig);
    // Readable context: up to half the model window (never under the former
    // 80K-character cap), so large windows keep mid-size dossiers in this mode
    // rather than switching to the tool mode below
    const readableCap = Math.max(
      MAX_READABLE_CHARS,
      Math.floor(getModelWindow(synapseConfig) / 2) * CHARS_PER_TOKEN,
    );
    const historyChars = useNeuroneStore.getState().messages.slice(-12)
      .reduce((n, m) => n + m.content.length, 0);
    const { text: contextJson, trim } = serializeContextWithin(
      contextToSerialize,
      effectiveFormat,
      { fullContext: fullContextForIndex, maxChars: readableCap },
      getInputCharBudget(synapseConfig, 'dialogue', historyChars + 12000),
    );
    useNeuroneStore.getState().setContextTrim('dialogue', trim);

    // Too large for the model window: rather than answering from a cut
    // context, the model reads the dossier through the graph tools. A
    // DataLake is only read through its tools: the tool mode then, whatever the size
    const lake = await readyLake(dossierId);
    if (trim || lake) {
      useNeuroneStore.getState().setContextTrim('dialogue', null);
      sanitizeMapRef.current = null;
      // Hidden deduction frame of an impulse ("Interroger"): sent with this question only
      const frame = deductionContextRef.current ?? '';
      deductionContextRef.current = null;
      // One conversation id from the first question, so the tool state follows it
      if (!useNeuroneStore.getState().currentConversationId) {
        useNeuroneStore.setState({ currentConversationId: generateUUID() });
      }
      if (isCloud && useNeuroneStore.getState().cloudPreviewEnabled) {
        setToolPreview({ question: text, frame, lake: !!lake });
        return;
      }
      void executeToolSend(text, frame);
      return;
    }

    // Build system prompt — browser-minimal for WebLLM, compact for small local, detailed for cloud
    // Graph context is interpolated into the system prompt (via {{GRAPH_CONTEXT}}).
    // neutralizeInjection escapes headings and delimiter tags in untrusted data.
    const isBrowser = synapseConfig.provider === 'transformersjs';
    const promptName = hypothesisMode && !isBrowser
      ? 'hypothesis'
      : isBrowser
        ? 'dialogue-system-browser'
        : isCompact
          ? 'dialogue-system-compact'
          : 'dialogue-system';
    // Context lives in a separate cacheable system block, placed BEFORE
    // the instructions. Both blocks are stable across dialogue turns →
    // full prefix cache hits (Anthropic) / KV-cache reuse (local).
    const contextMessage = buildContextSystemMessage(contextJson);
    let systemPrompt = getPrompt(promptName);

    // Chat formatting (no tables — the chat renderer is minimal) and target
    // answer length. Browser prompt already caps at 2-3 sentences.
    // Placed before the analyst instructions so those can still override them.
    if (!isBrowser) {
      const length = useNeuroneStore.getState().responseLength;
      systemPrompt += '\n\n' + loadPrompt('dialogue-format')
        + '\n\n' + loadPrompt(`dialogue-length-${length}`);
    }

    systemPrompt = withPseudonymNote(systemPrompt, sanitizeMapRef.current);

    // Append persistent analyst instructions for this dossier (if any).
    // Function replacement keeps `$&`-style sequences literal.
    const analystInstructions = useNeuroneStore.getState().dialogueInstructions.trim();
    if (analystInstructions) {
      const safeInstructions = sanitizeMapRef.current
        ? sanitizeText(analystInstructions, sanitizeMapRef.current)
        : analystInstructions;
      systemPrompt += '\n\n' + loadPrompt('dialogue-consignes')
        .replaceAll('{{INSTRUCTIONS}}', () => safeInstructions);
    }

    // Cap history sent to the LLM: old turns cost tokens every turn and
    // stop adding value — the graph context carries the durable facts.
    // The UI keeps displaying the full conversation.
    const MAX_HISTORY_MESSAGES = 12;
    const currentMessages = useNeuroneStore.getState().messages;
    let recentMessages = currentMessages.slice(-MAX_HISTORY_MESSAGES);
    // Anthropic requires the first message to be role=user
    while (recentMessages[0]?.role === 'assistant') {
      recentMessages = recentMessages.slice(1);
    }
    const llmMessages: LLMMessage[] = [
      contextMessage,
      { role: 'system', content: systemPrompt, cache: true },
      ...recentMessages.map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: sanitizeMapRef.current
          ? sanitizeText(m.content, sanitizeMapRef.current)
          : m.content,
      })),
    ];

    // Inject hidden deduction frame (from impulses) into the last user message for the LLM
    if (deductionContextRef.current) {
      const lastMsg = llmMessages[llmMessages.length - 1];
      if (lastMsg && lastMsg.role === 'user') {
        lastMsg.content = `${lastMsg.content}\n\n${deductionContextRef.current}`;
      }
      deductionContextRef.current = null;
    }

    // Short format reminder on the last user turn (LLM copy only, UI untouched):
    // models imitate the length and layout of earlier answers in the history
    // more than they follow the system prompt.
    if (!isBrowser) {
      const lastMsg = llmMessages[llmMessages.length - 1];
      if (lastMsg && lastMsg.role === 'user') {
        const length = useNeuroneStore.getState().responseLength;
        lastMsg.content = `${lastMsg.content}\n\n${loadPrompt(`dialogue-reminder-${length}`).trim()}`;
      }
    }

    // Cloud providers: show context preview before sending (if enabled)
    const cloudPreview = useNeuroneStore.getState().cloudPreviewEnabled;
    if (isCloud && cloudPreview) {
      setContextPreviewData({ context: contextToSerialize, llmMessages });
      return;
    }

    // Local providers: send directly
    void executeSend(llmMessages);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const conversationList = useNeuroneStore((s) => s.conversationList);
  const currentConversationId = useNeuroneStore((s) => s.currentConversationId);
  const selectConversation = useNeuroneStore((s) => s.selectConversation);
  const newConversation = useNeuroneStore((s) => s.newConversation);
  const removeConversation = useNeuroneStore((s) => s.removeConversation);
  const [showConvList, setShowConvList] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdown on click outside
  useEffect(() => {
    if (!showConvList) return;
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowConvList(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showConvList]);

  // What the open tab, the ZN filters and the query send (null: whole dossier)
  const queryScope = useQueryScope(dossierId);
  const dialogueTrim = useNeuroneStore((s) => s.contextTrims.dialogue);

  const currentTitle = currentConversationId
    ? conversationList.find((c) => c.id === currentConversationId)?.title ?? t('conversation')
    : t('new_conversation');

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar — always visible */}
      <div className="flex items-center gap-1 px-3 py-1.5 border-b border-border-default">
        {conversationList.length > 0 ? (
          <div className="relative flex-1 min-w-0" ref={dropdownRef}>
            <button
              onClick={() => setShowConvList(!showConvList)}
              className="flex items-center gap-1 text-xs text-text-secondary hover:text-text-primary truncate max-w-full"
            >
              <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${showConvList ? 'rotate-180' : ''}`} />
              <span className="truncate">{currentTitle}</span>
            </button>

            {/* Conversation list dropdown */}
            {showConvList && (
              <div className="absolute top-full left-0 mt-1 w-64 bg-bg-primary border border-border-default rounded shadow-lg z-10 max-h-48 overflow-y-auto">
                {conversationList.map((conv) => (
                  <div
                    key={conv.id}
                    className={`flex items-center gap-1 px-3 py-1.5 text-xs hover:bg-bg-secondary cursor-pointer group ${
                      conv.id === currentConversationId ? 'bg-bg-tertiary font-medium' : ''
                    }`}
                  >
                    <button
                      className="flex-1 text-left truncate text-text-primary"
                      onClick={() => {
                        void selectConversation(conv.id);
                        setShowConvList(false);
                      }}
                    >
                      {conv.title}
                    </button>
                    <button
                      className="shrink-0 text-text-tertiary hover:text-error opacity-0 group-hover:opacity-100"
                      onClick={(e) => {
                        e.stopPropagation();
                        forgetToolConversation(conv.id);
                        void removeConversation(conv.id, dossierId);
                      }}
                      title={t('delete')}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="flex-1" />
        )}

        <button
          onClick={() => {
            setDraftInstructions(dialogueInstructions);
            setShowInstructions(true);
          }}
          className={`shrink-0 p-1 ${dialogueInstructions.trim() ? 'text-accent' : 'text-text-tertiary'} hover:text-text-primary`}
          title={t('dialogue_instructions')}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => {
            const next = RESPONSE_LENGTHS[(RESPONSE_LENGTHS.indexOf(responseLength) + 1) % RESPONSE_LENGTHS.length];
            setResponseLength(next);
          }}
          className={`shrink-0 flex items-center gap-1 p-1 text-xs ${responseLength !== 'short' ? 'text-accent' : 'text-text-tertiary'} hover:text-text-primary`}
          title={t('response_length_title', { level: t(`response_length_${responseLength}`) })}
        >
          <AlignLeft className="w-3.5 h-3.5" />
          <span>{t(`response_length_${responseLength}`)}</span>
        </button>
        <button
          onClick={() => setHypothesisMode(!hypothesisMode)}
          className={`shrink-0 p-1 ${hypothesisMode ? 'text-accent' : 'text-text-tertiary'} hover:text-text-primary`}
          title={hypothesisMode ? t('hypothesis_enabled') : t('hypothesis_disabled')}
        >
          <Lightbulb className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={toggleEntityLinks}
          className={`shrink-0 p-1 ${entityLinksEnabled ? 'text-accent' : 'text-text-tertiary'} hover:text-text-primary`}
          title={entityLinksEnabled ? t('entity_links_enabled') : t('entity_links_disabled')}
        >
          {entityLinksEnabled ? (
            <Link className="w-3.5 h-3.5" />
          ) : (
            <Unlink className="w-3.5 h-3.5" />
          )}
        </button>
        <button
          onClick={() => {
            newConversation(dossierId);
            setShowConvList(false);
          }}
          disabled={messages.length === 0}
          className="shrink-0 p-1 text-text-tertiary hover:text-text-primary disabled:opacity-30 disabled:cursor-default"
          title={t('new_conversation')}
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {messages.length === 0 && !isStreaming && (
          <div className="text-center text-sm text-text-tertiary mt-8">
            {t('empty_state')}
          </div>
        )}

        {messages.map((msg) => (
          <DialogueMessage
            key={msg.id}
            message={msg}
            onEntityClick={handleEntityClick}
            onShowElements={handleShowElements}
            onSelectLake={getHostAPI().datalake?.select ? handleSelectLake : undefined}
            showToolLog={toolLogVisible}
            entityMap={entityMap}
            entityLinksEnabled={entityLinksEnabled}
          />
        ))}

        {/* Streaming / thinking indicator */}
        {isStreaming && (
          <div className="flex justify-start mb-3">
            <div className="max-w-[80%] px-3 py-2 rounded text-sm bg-bg-tertiary text-text-primary border border-border-default">
              {streamingContent ? (
                <div className="whitespace-pre-wrap break-words">
                  {sanitizeMapRef.current
                    ? desanitizeText(streamingContent, sanitizeMapRef.current)
                    : streamingContent}
                  <span className="inline-block w-1.5 h-3.5 bg-text-primary ml-0.5 animate-pulse" />
                </div>
              ) : synapseConfig?.provider === 'transformersjs' && transformersStatus === 'loading' ? (
                <div className="py-0.5 min-w-[180px]">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-xs text-text-tertiary">{t('transformers_loading')}</span>
                    <span className="text-xs text-text-tertiary">{Math.round(transformersProgress)}%</span>
                  </div>
                  <div className="w-full h-1.5 bg-bg-secondary rounded overflow-hidden">
                    <div
                      className="h-full bg-accent rounded transition-[width] duration-200"
                      style={{ width: `${transformersProgress}%` }}
                    />
                  </div>
                  {transformersProgressText && (
                    <p className="text-xs text-text-tertiary truncate mt-0.5">{transformersProgressText}</p>
                  )}
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-text-tertiary py-0.5">
                  <ThinkingDots />
                  <span className="text-xs ml-1">{t('analyzing_graph')}</span>
                </div>
              )}
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="border-t border-border-default p-3">
        {queryScope !== null && (
          <p className="text-xs text-text-tertiary mb-1.5">
            {t('context_limited_query', queryScope)}
          </p>
        )}
        {dialogueTrim && (
          <div className="flex items-start gap-2 mb-1.5">
            <p className="flex-1 text-xs text-warning">
              {t('context_trimmed', { omitted: dialogueTrim.omitted, total: dialogueTrim.total })}
            </p>
            <button
              onClick={() => useNeuroneStore.getState().setContextTrim('dialogue', null)}
              className="text-text-tertiary hover:text-text-primary shrink-0"
              title={t('close')}
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={hypothesisMode ? t('hypothesis_placeholder') : t('ask_placeholder')}
            disabled={isStreaming || !synapseConfig}
            className="flex-1 px-3 py-2 text-sm border border-border-default rounded bg-bg-primary text-text-primary placeholder:text-text-tertiary disabled:opacity-50"
          />
          {isStreaming ? (
            <button
              onClick={() => abortRef.current?.abort()}
              className="px-3 py-2 text-sm font-medium text-white bg-error rounded hover:bg-error/90"
              title={t('stop')}
            >
              <Square className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={handleSend}
              disabled={!input.trim() || !synapseConfig}
              className="px-3 py-2 text-sm font-medium text-white bg-accent rounded hover:bg-accent/90 disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Per-dossier analyst instructions modal */}
      {showInstructions && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="w-full max-w-md m-4 bg-bg-primary border border-border-default rounded shadow-lg">
            <div className="flex items-center justify-between px-4 py-2 border-b border-border-default">
              <span className="text-sm font-semibold text-text-primary">
                {t('dialogue_instructions')}
              </span>
              <button
                onClick={() => setShowInstructions(false)}
                className="text-text-tertiary hover:text-text-primary"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4">
              <textarea
                value={draftInstructions}
                onChange={(e) => setDraftInstructions(e.target.value)}
                rows={5}
                autoFocus
                placeholder={t('dialogue_instructions_placeholder')}
                className="w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent resize-y"
              />
              <p className="text-xs text-text-tertiary mt-1">
                {t('dialogue_instructions_hint')}
              </p>
            </div>
            <div className="flex justify-end gap-2 px-4 py-2 border-t border-border-default">
              <button
                onClick={() => setShowInstructions(false)}
                className="px-3 py-1.5 text-xs border border-border-default rounded hover:bg-bg-secondary text-text-primary"
              >
                {t('cancel')}
              </button>
              <button
                onClick={() => {
                  void saveDialogueInstructions(dossierId, draftInstructions);
                  setShowInstructions(false);
                }}
                className="px-3 py-1.5 text-xs font-medium text-white bg-accent rounded hover:bg-accent/90"
              >
                {t('save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tool mode preview: what the first request carries; tool results follow in the log */}
      {toolPreview && toolPreviewData && (
        <ContextPreview
          rawData={toolPreviewData}
          notice={toolPreview.lake ? t('preview_datalake_clear') : undefined}
          onConfirm={() => {
            const { question, frame } = toolPreview;
            setToolPreview(null);
            void executeToolSend(question, frame);
          }}
          onCancel={() => setToolPreview(null)}
        />
      )}

      {/* Context preview modal (cloud providers only) */}
      {contextPreviewData && (
        <ContextPreview
          context={contextPreviewData.context}
          onConfirm={() => {
            const msgs = contextPreviewData.llmMessages;
            setContextPreviewData(null);
            void executeSend(msgs);
          }}
          onCancel={() => setContextPreviewData(null)}
        />
      )}
    </div>
  );
}
