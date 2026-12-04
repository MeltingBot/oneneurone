import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { getHostAPI } from '../hostAPI.ts';

export interface TagOption {
  name: string;
  /** TagSet icon (Lucide name); null for plain dossier tags or custom icons. */
  icon: string | null;
  /** True for Tag Manager TagSets, false for tags only used in the dossier. */
  isTagSet: boolean;
}

interface TagPickerProps {
  value: string;
  options: TagOption[];
  onChange: (value: string) => void;
  /** Value outside `options` offered first, dimmed (e.g. the raw extracted type when no tag matches). */
  rawOption?: string;
  placeholder?: string;
  filterPlaceholder?: string;
  noResultsLabel?: string;
  /** Rendered dimmed, with this text as tooltip (e.g. tag without TagSet). */
  dimmedHint?: string;
}

const MARGIN = 8;
const LIST_MAX_HEIGHT = 280;

function TagIcon({ name }: { name: string | null }) {
  // ZN's icon set via the plugin API — importing lucide's `icons` would bundle every icon
  const Icon: React.ComponentType<{ size?: number; className?: string }> | undefined =
    name ? getHostAPI().icons?.[name] : undefined;
  if (!Icon) return <span className="w-3.5 shrink-0" />;
  return <Icon size={14} className="text-text-tertiary shrink-0" />;
}

/** Tag selector styled like ZN's tag suggestions (TagsEditor + DropdownPortal). */
export function TagPicker({
  value,
  options,
  onChange,
  rawOption,
  placeholder,
  filterPlaceholder,
  noResultsLabel,
  dimmedHint,
}: TagPickerProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [position, setPosition] = useState({ top: 0, left: 0, width: 0, maxHeight: LIST_MAX_HEIGHT });
  const anchorRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const selected = options.find((o) => o.name === value);
  const label = value || placeholder || '';
  const isPlaceholder = !value;

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? options.filter((o) => o.name.toLowerCase().includes(q)) : options;
  }, [options, filter]);

  // Position the list under the trigger, clamped to the viewport (opens upward if needed)
  useEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      // Filter field + padding sit above the scrollable list
      const chrome = 40;
      const below = window.innerHeight - rect.bottom - 4 - MARGIN;
      const above = rect.top - 4 - MARGIN;
      const openUp = below < 200 && above > below;
      const maxHeight = Math.max(120, Math.min(LIST_MAX_HEIGHT, (openUp ? above : below) - chrome));
      const h = listRef.current?.offsetHeight ?? maxHeight + chrome;
      const top = openUp ? Math.max(MARGIN, rect.top - 4 - h) : rect.bottom + 4;
      setPosition({ top, left: rect.left, width: rect.width, maxHeight });
    };
    update();
    const raf = requestAnimationFrame(update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    filterRef.current?.focus();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (listRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    setFilter('');
  };

  const pick = (name: string) => {
    onChange(name);
    close();
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => (open ? close() : setOpen(true))}
        title={dimmedHint}
        className={`w-full flex items-center gap-2 px-2 py-1.5 text-sm text-left rounded border bg-bg-primary sketchy-border focus:outline-none focus:border-accent ${
          open ? 'border-accent' : 'border-border-default hover:border-border-strong'
        }`}
      >
        <TagIcon name={selected?.icon ?? null} />
        <span
          className={`flex-1 truncate ${
            isPlaceholder || dimmedHint ? 'text-text-tertiary' : 'text-text-primary'
          }`}
        >
          {label}
        </span>
        <ChevronDown size={14} className="text-text-tertiary shrink-0" />
      </button>

      {open && createPortal(
        <div
          ref={listRef}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}
          className="fixed z-[9999] bg-bg-primary border border-border-default sketchy-border-soft panel-shadow py-1"
          style={{ top: position.top, left: position.left, width: Math.max(position.width, 180) }}
        >
          <div className="px-2 pb-1">
            <input
              ref={filterRef}
              type="text"
              value={filter}
              placeholder={filterPlaceholder}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && filtered.length === 1) pick(filtered[0].name); }}
              className="w-full px-2 py-0.5 text-xs bg-bg-secondary border border-border-default rounded focus:outline-none focus:border-accent text-text-primary placeholder:text-text-tertiary"
            />
          </div>
          <div className="overflow-y-auto" style={{ maxHeight: position.maxHeight }}>
            {rawOption && !filter.trim() && (
              <button
                type="button"
                onClick={() => pick(rawOption)}
                className="w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary flex items-center gap-2 text-text-tertiary"
              >
                <span className="w-3.5 shrink-0" />
                <span className="flex-1 truncate">{rawOption}</span>
                {rawOption === value && <Check size={12} className="text-accent shrink-0" />}
              </button>
            )}
            {filtered.map((o, i) => (
              <button
                key={o.name}
                // Separate Tag Manager TagSets from tags only used in the dossier
                style={!o.isTagSet && i > 0 && filtered[i - 1].isTagSet ? { borderTop: '1px solid var(--color-border-default)' } : undefined}
                type="button"
                onClick={() => pick(o.name)}
                className={`w-full px-2 py-1.5 text-xs text-left hover:bg-bg-secondary flex items-center gap-2 ${
                  o.isTagSet ? 'text-text-primary' : 'text-text-secondary'
                }`}
              >
                <TagIcon name={o.icon} />
                <span className="flex-1 truncate">{o.name}</span>
                {o.name === value && <Check size={12} className="text-accent shrink-0" />}
              </button>
            ))}
            {filtered.length === 0 && noResultsLabel && (
              <div className="px-2 py-1.5 text-xs text-text-tertiary">{noResultsLabel}</div>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
