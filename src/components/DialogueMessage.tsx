import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { Copy, Check } from 'lucide-react';
import { LAKE_LINK_PREFIX, LAKE_SELECT_LIMIT, type ConversationMessage, type LakeSelection } from '../types/neurone.ts';

interface DialogueMessageProps {
  message: ConversationMessage;
  onEntityClick?: (elementId: string, label: string) => void;
  /** Select on the canvas the elements a tool-mode answer proposes */
  onShowElements?: (elementIds: string[]) => void;
  /** Select in its DataLake the rows an answer offers (contract 10) */
  onSelectLake?: (selection: LakeSelection) => void;
  /** Show the tool log under tool-mode answers (setting) */
  showToolLog?: boolean;
  /** Map of lowercase entity label → element ID for auto-linking */
  entityMap?: Map<string, string>;
  entityLinksEnabled?: boolean;
}

// ─── Auto-tag entity names in plain text ────────────────────
// Pre-processes LLM output: wraps known entity names with **bold**
// so the markdown renderer can detect and link them.

// Unicode-aware word boundary: matches position NOT preceded/followed by a letter
// (including accented: é, è, ç, ô, ş, etc.) or digit.
// JS \b only considers [a-zA-Z0-9_] — fails on "Société", "L'Usine", "Şenol".
const WB_BEFORE = '(?<![a-zA-ZÀ-ÖØ-öø-ÿĀ-žŞşĞğ0-9])';
const WB_AFTER = '(?![a-zA-ZÀ-ÖØ-öø-ÿĀ-žŞşĞğ0-9])';

function autoTagEntities(content: string, entityMap: Map<string, string>): string {
  if (entityMap.size === 0) return content;

  // Sort labels longest-first so "Nautec Solutions" matches before "Nautec"
  const labels = [...entityMap.keys()]
    .filter((l) => l.length >= 4)
    .sort((a, b) => b.length - a.length);

  for (const label of labels) {
    // Escape regex special chars (handles "A.Ş." etc.)
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`${WB_BEFORE}(${escaped})${WB_AFTER}`, 'gi');
    // Only outside **bold** spans: a name already tagged (or bolded by the
    // model) is left alone, and the names around it are still tagged
    content = content
      .split(/(\*\*[^*]+\*\*)/)
      .map((part) => (part.startsWith('**') && part.endsWith('**') && part.length > 4 ? part : part.replace(regex, '**$1**')))
      .join('');
  }

  return content;
}

// ─── Lightweight markdown renderer ──────────────────────────

function renderInline(
  text: string,
  onEntityClick?: (elementId: string, label: string) => void,
  entityMap?: Map<string, string>,
  entityLinksEnabled?: boolean,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Match bold, italic, inline code
  const re = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const boldGroup = match[2];
    const italicGroup = match[3];
    const codeGroup = match[4];

    if (boldGroup) {
      // Check if bold text matches an entity label (exact, then partial)
      let elementId: string | undefined;
      if (entityLinksEnabled && entityMap) {
        const lower = boldGroup.toLowerCase();
        elementId = entityMap.get(lower);
        if (!elementId && lower.length >= 3) {
          // Tier 2a: bold text is a prefix of a label
          // "Nautec" → "Nautec Solutions", "Sophie" → "Sophie Arnaud"
          let bestLabel = '';
          for (const [label, id] of entityMap) {
            if (label.startsWith(lower) && label.length > bestLabel.length) {
              elementId = id;
              bestLabel = label;
            }
          }
          // Tier 2b: a label is a prefix of the bold text (LLM adds context)
          // "Petrov & Associates (Limassol)" → "Petrov & Associates"
          if (!elementId) {
            let longestLabel = '';
            for (const [label, id] of entityMap) {
              if (lower.startsWith(label) && label.length > longestLabel.length) {
                elementId = id;
                longestLabel = label;
              }
            }
          }
          // Tier 3: first-word unique match
          // "Deniz Teknologie..." → "Deniz Teknoloji Holding"
          if (!elementId) {
            const firstWord = lower.split(/\s+/)[0]!;
            if (firstWord.length >= 4) {
              let uniqueId: string | undefined;
              let count = 0;
              for (const [label, id] of entityMap) {
                if (label.split(/\s+/)[0] === firstWord) {
                  uniqueId = id;
                  count++;
                }
              }
              if (count === 1) elementId = uniqueId;
            }
          }
        }
      }

      if (elementId && onEntityClick) {
        nodes.push(
          // A span, not a button: copied with the text and pasted elsewhere, the name stays (an editor drops buttons)
          <span
            key={match.index}
            role="button"
            tabIndex={0}
            onClick={() => onEntityClick(elementId, boldGroup)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onEntityClick(elementId, boldGroup);
              }
            }}
            className="font-medium text-accent hover:underline cursor-pointer"
            title={elementId.startsWith(LAKE_LINK_PREFIX) ? `Voir ${boldGroup} dans le DataLake` : `Voir ${boldGroup} dans le graphe`}
          >
            {boldGroup}
          </span>,
        );
      } else {
        nodes.push(<strong key={match.index}>{boldGroup}</strong>);
      }
    } else if (italicGroup) {
      nodes.push(<em key={match.index}>{italicGroup}</em>);
    } else if (codeGroup) {
      nodes.push(
        <code key={match.index} className="px-1 py-0.5 bg-bg-secondary rounded text-xs font-mono">
          {codeGroup}
        </code>,
      );
    }

    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes.length > 0 ? nodes : [text];
}

function renderMarkdown(
  content: string,
  onEntityClick?: (elementId: string, label: string) => void,
  entityMap?: Map<string, string>,
  entityLinksEnabled?: boolean,
): ReactNode {
  const lines = content.split('\n');
  const blocks: ReactNode[] = [];
  let listItems: ReactNode[] = [];
  let listType: 'ul' | 'ol' | null = null;

  const flushList = () => {
    if (listItems.length > 0 && listType) {
      const Tag = listType;
      blocks.push(
        <Tag key={`list-${blocks.length}`} className={listType === 'ul' ? 'list-disc ml-4' : 'list-decimal ml-4'}>
          {listItems}
        </Tag>,
      );
      listItems = [];
      listType = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    // Markdown table (the prompt forbids them, but models still emit some):
    // too wide for the side panel → render each row as a list item,
    // "first cell — Header: value ; Header: value".
    if (trimmed.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) {
        const cells = lines[i]!.trim().replace(/^\|/, '').replace(/\|$/, '')
          .split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) rows.push(cells);
        i++;
      }
      i--;
      const [rawHeader, ...body] = rows;
      // Headers are often bolded by the model — strip so they don't look like entities
      const header = rawHeader?.map((h) => h.replace(/\*\*/g, ''));
      if (header && body.length > 0) {
        flushList();
        blocks.push(
          <ul key={`table-${i}`} className="list-disc ml-4">
            {body.map((cells, r) => {
              const rest = cells.slice(1)
                .map((c, k) => (header[k + 1] ? `${header[k + 1]} : ${c}` : c))
                .join(' ; ');
              return (
                <li key={r}>
                  {renderInline(rest ? `${cells[0]} — ${rest}` : cells[0] ?? '', onEntityClick, entityMap, entityLinksEnabled)}
                </li>
              );
            })}
          </ul>,
        );
        continue;
      }
      // Single row: fall through as a plain paragraph of its cells
      if (header) {
        flushList();
        blocks.push(<p key={i}>{renderInline(header.join(' — '), onEntityClick, entityMap, entityLinksEnabled)}</p>);
      }
      continue;
    }

    // Bullet list
    if (/^[-•]\s+/.test(trimmed)) {
      if (listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(<li key={i}>{renderInline(trimmed.replace(/^[-•]\s+/, ''), onEntityClick, entityMap, entityLinksEnabled)}</li>);
      continue;
    }

    // Numbered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      if (listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(<li key={i}>{renderInline(trimmed.replace(/^\d+[.)]\s+/, ''), onEntityClick, entityMap, entityLinksEnabled)}</li>);
      continue;
    }

    flushList();

    // Empty line → spacing
    if (!trimmed) {
      blocks.push(<div key={i} className="h-2" />);
      continue;
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(trimmed)) {
      blocks.push(<hr key={i} className="border-t border-border-default my-2" />);
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!;
      const style = level === 1
        ? 'text-sm font-semibold mt-3 mb-1'
        : level === 2
          ? 'text-sm font-semibold mt-2 mb-0.5'
          : 'text-xs font-medium text-text-secondary mt-2 mb-0.5';
      blocks.push(
        <div key={i} className={style}>
          {renderInline(text, onEntityClick, entityMap, entityLinksEnabled)}
        </div>,
      );
      continue;
    }

    // Regular paragraph
    blocks.push(<p key={i}>{renderInline(trimmed, onEntityClick, entityMap, entityLinksEnabled)}</p>);
  }

  flushList();
  return <>{blocks}</>;
}

// ─── Component ──────────────────────────────────────────────

export function DialogueMessage({ message, onEntityClick, onShowElements, onSelectLake, showToolLog, entityMap, entityLinksEnabled }: DialogueMessageProps) {
  const { t } = useTranslation('neurone');
  const isUser = message.role === 'user';
  const [copied, setCopied] = useState(false);

  // DataLake rows the answer cites, linked by their label; a graph element of the same label comes first
  const links = useMemo(() => {
    if (!message.lakeLinks?.length) return entityMap;
    const map = new Map<string, string>();
    for (const l of message.lakeLinks) {
      const key = l.label.toLowerCase();
      if (!map.has(key)) map.set(key, `${LAKE_LINK_PREFIX}${l.lake}/${l.row}`);
    }
    for (const [k, v] of entityMap ?? []) map.set(k, v);
    return map;
  }, [message.lakeLinks, entityMap]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'} mb-3 group`}>
      <div
        className={`max-w-[80%] px-3 py-2 rounded text-sm ${
          isUser
            ? 'bg-accent text-white'
            : 'bg-bg-tertiary text-text-primary border border-border-default'
        }`}
      >
        <div className="break-words">
          {isUser ? (
            <span className="whitespace-pre-wrap">{message.content}</span>
          ) : (
            renderMarkdown(
              entityLinksEnabled && links
                ? autoTagEntities(message.content, links)
                : message.content,
              onEntityClick,
              links,
              entityLinksEnabled,
            )
          )}
        </div>

        {!isUser && message.unverifiedRefs && message.unverifiedRefs.length > 0 && (
          <p className="mt-1.5 text-xs text-warning">
            {t('tools_unverified', { refs: message.unverifiedRefs.join(', ') })}
          </p>
        )}

        {!isUser && message.showIds && message.showIds.length > 0 && onShowElements && (
          <button
            onClick={() => onShowElements(message.showIds!)}
            className="mt-1.5 text-xs text-text-secondary hover:text-text-primary underline"
          >
            {t('tools_show', { count: message.showIds.length })}
          </button>
        )}

        {!isUser && onSelectLake && message.lakeSelections?.map((sel) => {
          // Past what a selection holds, ZN opens the query in its query panel instead
          const count = sel.query ? sel.total ?? 0 : sel.ids.length;
          const opens = sel.query !== undefined && count + sel.ids.length > LAKE_SELECT_LIMIT;
          const where = sel.name ? ` — ${sel.name}` : '';
          return (
            <button
              key={sel.lake}
              onClick={() => onSelectLake(sel)}
              title={sel.query}
              className="mt-1.5 mr-3 text-xs text-text-secondary hover:text-text-primary underline"
            >
              {(opens ? t('tools_lake_query', { count }) : t('tools_lake_select', { count })) + where}
            </button>
          );
        })}

        {!isUser && showToolLog && message.toolInfo && (
          <details className="mt-1.5">
            <summary className="text-xs text-text-tertiary cursor-pointer hover:text-text-secondary">
              {t('tools_log', { count: message.toolLog?.length ?? 0 })}
            </summary>
            <p className="mt-1 text-xs text-text-tertiary">
              {t('tools_route', {
                route: message.toolInfo.route || '-',
                transport: t(message.toolInfo.transport === 'json' ? 'tools_transport_json' : 'tools_transport_native'),
              })}
              {message.toolInfo.nudged ? ` · ${t('tools_nudged')}` : ''}
            </p>
            <div className="mt-1 space-y-1.5">
              {(message.toolLog ?? []).map((entry, i) => (
                <div key={i} className="text-xs">
                  <div className={entry.error ? 'text-warning' : 'text-text-secondary'}>
                    <span className="font-medium">{entry.tool}</span> {entry.args}
                  </div>
                  <pre className="mt-0.5 font-mono bg-bg-secondary border border-border-default rounded p-1.5 text-text-primary whitespace-pre-wrap break-all max-h-32 overflow-y-auto">
                    {entry.result}
                  </pre>
                </div>
              ))}
            </div>
          </details>
        )}

        <div className="flex items-center justify-between mt-1 gap-2">
          <span
            className={`text-xs ${
              isUser ? 'text-white/70' : 'text-text-tertiary'
            }`}
          >
            {new Date(message.timestamp).toLocaleTimeString(undefined, {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>

          {!isUser && (
            <button
              onClick={handleCopy}
              className="opacity-0 group-hover:opacity-100 transition-opacity p-0.5 text-text-tertiary hover:text-text-secondary"
              title={t('copy')}
            >
              {copied ? (
                <Check className="w-3 h-3 text-success" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
