// ─── Anomaly Card ──────────────────────────────────────────
//
// Single coherence anomaly card. Displays category, severity,
// title, description, confidence, and element references.
// Synthesis cards render Markdown and have a copy button.

import { useState, useCallback, type ReactNode } from 'react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { Clock, GitBranch, Copy, AlertTriangle, FileText, X, MessageSquare, Clipboard, Check } from 'lucide-react';
import { getHostAPI } from '../hostAPI.ts';
import type { Anomaly, AnomalyCategory, AnomalySeverity } from '../types/neurone.ts';

const CATEGORY_ICONS: Record<AnomalyCategory, typeof Clock> = {
  temporal: Clock,
  graph: GitBranch,
  duplicate: Copy,
  factual: AlertTriangle,
  synthesis: FileText,
};

const SEVERITY_COLORS: Record<AnomalySeverity, string> = {
  high: 'text-error',
  medium: 'text-warning',
  low: 'text-text-secondary',
};

const SEVERITY_BORDERS: Record<AnomalySeverity, string> = {
  high: 'border-l-2 border-error',
  medium: 'border-l-2 border-warning',
  low: '',
};

// ─── Lightweight Markdown renderer (no entity links) ────────

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    if (match[2]) nodes.push(<strong key={match.index}>{match[2]}</strong>);
    else if (match[3]) nodes.push(<em key={match.index}>{match[3]}</em>);
    else if (match[4]) nodes.push(<code key={match.index} className="px-1 py-0.5 bg-bg-secondary rounded text-[10px] font-mono">{match[4]}</code>);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes.length > 0 ? nodes : [text];
}

function renderMarkdownBlock(content: string): ReactNode {
  const lines = content.split('\n');
  const blocks: ReactNode[] = [];
  let listItems: ReactNode[] = [];

  const flushList = () => {
    if (listItems.length > 0) {
      blocks.push(<ul key={`ul-${blocks.length}`} className="list-disc ml-4 space-y-0.5">{listItems}</ul>);
      listItems = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (/^[-•]\s+/.test(trimmed)) {
      listItems.push(<li key={i} className="text-xs text-text-secondary leading-relaxed">{renderInline(trimmed.replace(/^[-•]\s+/, ''))}</li>);
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      listItems.push(<li key={i} className="text-xs text-text-secondary leading-relaxed">{renderInline(trimmed.replace(/^\d+[.)]\s+/, ''))}</li>);
      continue;
    }

    flushList();

    if (!trimmed) { blocks.push(<div key={i} className="h-1.5" />); continue; }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const cls = level <= 2
        ? 'text-xs font-semibold text-text-primary mt-2 mb-0.5'
        : 'text-xs font-medium text-text-secondary mt-1.5 mb-0.5';
      blocks.push(<div key={i} className={cls}>{renderInline(headingMatch[2]!)}</div>);
      continue;
    }

    blocks.push(<p key={i} className="text-xs text-text-secondary leading-relaxed">{renderInline(trimmed)}</p>);
  }

  flushList();
  return <>{blocks}</>;
}

// ─── Component ──────────────────────────────────────────────

interface AnomalyCardProps {
  anomaly: Anomaly;
  labelMap: Map<string, string>;
  onDismiss: (id: string) => void;
  onAsk: (anomaly: Anomaly) => void;
}

export function AnomalyCard({ anomaly, labelMap, onDismiss, onAsk }: AnomalyCardProps) {
  const { t } = useTranslation('neurone');
  const Icon = CATEGORY_ICONS[anomaly.category];
  const color = SEVERITY_COLORS[anomaly.severity];
  const border = SEVERITY_BORDERS[anomaly.severity];
  const isDismissed = !!anomaly.dismissedAt;
  const isSynthesis = anomaly.category === 'synthesis';

  const [copied, setCopied] = useState(false);

  // Resolve element IDs to labels (keep id for navigation)
  const elementRefs = anomaly.elementIds
    .map((id) => ({ id, label: labelMap.get(id) ?? id }))
    .filter((ref, i, arr) => arr.findIndex((r) => r.label === ref.label) === i);

  const navigateToElement = useCallback((elementId: string) => {
    try {
      const { useSelectionStore, useViewStore, useDossierStore } = getHostAPI().stores;
      const { selectElement, clearSelection } = useSelectionStore.getState();
      const { requestViewportChange, setDisplayMode, displayMode } = useViewStore.getState();
      const elements = useDossierStore.getState().elements;
      const el = elements.find((e: any) => e.id === elementId);
      if (!el) return;

      if (displayMode !== 'canvas') setDisplayMode('canvas');
      clearSelection();
      selectElement(el.id);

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
    } catch { /* ignore navigation errors */ }
  }, []);

  const handleCopy = () => {
    void navigator.clipboard.writeText(anomaly.description).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div
      className={`border border-border-default rounded p-2.5 ${border} ${
        isDismissed ? 'opacity-40' : ''
      }`}
    >
      <div className="flex items-start gap-2">
        <Icon className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${color}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <span className={`text-[10px] font-semibold uppercase ${color}`}>
              {t('coherence_category_' + anomaly.category)}
            </span>
            <span className="text-[10px] text-text-tertiary">
              {anomaly.requiresLLM ? t('coherence_source_llm') : t('coherence_source_logic')}
            </span>
            {anomaly.confidence < 1 && (
              <span className="text-[10px] bg-bg-tertiary px-1 rounded text-text-secondary">
                {Math.round(anomaly.confidence * 100)}%
              </span>
            )}
          </div>
          <p className="text-sm font-semibold text-text-primary leading-snug">
            {anomaly.title}
          </p>

          {isSynthesis ? (
            <div className="mt-1">
              {renderMarkdownBlock(anomaly.description)}
            </div>
          ) : (
            <p className="text-xs text-text-secondary leading-relaxed mt-0.5">
              {anomaly.description}
            </p>
          )}

          {elementRefs.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1.5">
              {elementRefs.map((ref, i) => (
                <button
                  key={`${i}-${ref.id}`}
                  onClick={() => navigateToElement(ref.id)}
                  className="text-[10px] px-1.5 py-0.5 bg-bg-tertiary text-text-secondary rounded hover:bg-accent/10 hover:text-accent cursor-pointer transition-colors"
                  title={t('navigate_to_element')}
                >
                  {ref.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {!isDismissed && (
          <div className="flex items-center gap-0.5 shrink-0">
            {isSynthesis && (
              <button
                onClick={handleCopy}
                className="p-1 text-text-tertiary hover:text-text-primary"
                title={t('copy')}
              >
                {copied
                  ? <Check className="w-3.5 h-3.5 text-success" />
                  : <Clipboard className="w-3.5 h-3.5" />}
              </button>
            )}
            {!isSynthesis && (
              <button
                onClick={() => onAsk(anomaly)}
                className="p-1 text-text-tertiary hover:text-text-primary"
                title={t('ask_about_this')}
              >
                <MessageSquare className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              onClick={() => onDismiss(anomaly.id)}
              className="p-1 text-text-tertiary hover:text-text-primary"
              title={t('mark_as_read')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
