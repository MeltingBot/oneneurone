import { useMemo, useState } from 'react';
import { X, Plus } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation.ts';
import { getHostAPI } from '../hostAPI.ts';
import { useNeuroneStore } from '../stores/neuroneStore.ts';
import {
  NER_ENTITY_TYPES,
  autoResolveTypeTag,
  normalizeTag,
} from '../utils/tagResolver.ts';
import { TagPicker, type TagOption } from './TagPicker.tsx';

const INPUT_CLASS =
  'w-full px-2 py-1.5 text-sm rounded border border-border-default bg-bg-primary text-text-primary focus:outline-none focus:border-accent';

// Inline: arbitrary Tailwind values are not in ZN's compiled CSS (external plugin mode)
const ROW_GRID = { gridTemplateColumns: 'minmax(0,2fr) minmax(0,3fr) 16px' };

const noopTagSetStore = () => undefined;

/** Settings tab: map extracted entity types to ZN tags (Tag Manager TagSets). */
export function TagMappingPanel() {
  const { t } = useTranslation('neurone');
  const mappings = useNeuroneStore((s) => s.typeTagMappings);
  const setMapping = useNeuroneStore((s) => s.setTypeTagMapping);
  const removeMapping = useNeuroneStore((s) => s.removeTypeTagMapping);
  const useTagSetStore = getHostAPI().stores.useTagSetStore ?? noopTagSetStore;
  const tagSets: Map<string, { name: string; defaultVisual?: { icon: string | null } }> | undefined =
    useTagSetStore((s: any) => s.tagSets);
  const elements: any[] | undefined = getHostAPI().stores.useDossierStore((s: any) => s.elements);

  const [newTerm, setNewTerm] = useState('');
  const [newTag, setNewTag] = useState('');

  const tagSetKeys = useMemo(() => {
    const keys = new Set<string>();
    if (tagSets) for (const ts of tagSets.values()) keys.add(normalizeTag(ts.name));
    return keys;
  }, [tagSets]);

  // Existing tags only: Tag Manager TagSets (with icon) + tags used in the open dossier
  const options = useMemo<TagOption[]>(() => {
    const byKey = new Map<string, TagOption>();
    if (tagSets) {
      for (const ts of tagSets.values()) {
        byKey.set(normalizeTag(ts.name), { name: ts.name, icon: ts.defaultVisual?.icon ?? null, isTagSet: true });
      }
    }
    for (const el of elements ?? []) {
      for (const tag of (el.tags ?? []) as string[]) {
        const key = normalizeTag(tag);
        if (key && tag !== 'source:neurone' && !byKey.has(key)) byKey.set(key, { name: tag, icon: null, isTagSet: false });
      }
    }
    // TagSets first, then dossier-only tags
    return Array.from(byKey.values()).sort((a, b) =>
      a.isTagSet !== b.isTagSet ? (a.isTagSet ? -1 : 1) : a.name.localeCompare(b.name, 'fr'));
  }, [tagSets, elements]);

  const builtInKeys = new Set(NER_ENTITY_TYPES.map(normalizeTag));
  const customTerms = Object.keys(mappings).filter((term) => !builtInKeys.has(normalizeTag(term)));

  const handleAdd = () => {
    const typed = newTerm.trim();
    if (!typed || !newTag) return;
    // Reuse the built-in row when the term matches a standard NER type
    const term = NER_ENTITY_TYPES.find((ty) => normalizeTag(ty) === normalizeTag(typed)) ?? typed;
    setMapping(term, newTag);
    setNewTerm('');
    setNewTag('');
  };

  const renderRow = (term: string, removable: boolean) => {
    const auto = autoResolveTypeTag(term);
    const effective = (mappings[term] ?? '').trim() || auto;
    const isTagSet = tagSetKeys.has(normalizeTag(effective));
    const autoIsExisting = options.some((o) => o.name === auto);
    // Picking the tag the automatic resolution would choose anyway clears the mapping
    const handleChange = (tag: string) => {
      if (tag !== auto) setMapping(term, tag);
      else if (removable) setMapping(term, '');
      else removeMapping(term);
    };
    return (
      <div key={term} style={ROW_GRID} className="grid items-center gap-2">
        <span className="text-sm text-text-primary truncate" title={term}>{term}</span>
        <TagPicker
          value={effective}
          options={options}
          onChange={handleChange}
          rawOption={autoIsExisting ? undefined : auto}
          dimmedHint={isTagSet ? undefined : t('tag_mapping_no_tagset')}
          filterPlaceholder={t('tag_mapping_filter')}
          noResultsLabel={t('tag_mapping_no_results')}
        />
        {removable ? (
          <button
            onClick={() => removeMapping(term)}
            title={t('tag_mapping_remove')}
            className="text-text-tertiary hover:text-text-primary"
          >
            <X className="w-4 h-4" />
          </button>
        ) : <span />}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <p className="text-xs text-text-secondary">{t('tag_mapping_hint')}</p>

      <div className="space-y-2">
        <div style={ROW_GRID} className="grid gap-2">
          <span className="text-xs text-text-secondary font-medium uppercase tracking-wider">{t('tag_mapping_term')}</span>
          <span className="text-xs text-text-secondary font-medium uppercase tracking-wider">{t('tag_mapping_tag')}</span>
          <span />
        </div>
        {NER_ENTITY_TYPES.map((term) => renderRow(term, false))}
        {customTerms.map((term) => renderRow(term, true))}
      </div>

      <div className="border-t border-border-default pt-4 space-y-2">
        <label className="block text-xs font-medium text-text-primary">{t('tag_mapping_add_title')}</label>
        <div style={ROW_GRID} className="grid items-center gap-2">
          <input
            type="text"
            value={newTerm}
            placeholder={t('tag_mapping_term_placeholder')}
            onChange={(e) => setNewTerm(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleAdd(); }}
            className={`${INPUT_CLASS} sketchy-border`}
          />
          <TagPicker
            value={newTag}
            options={options}
            onChange={setNewTag}
            placeholder={t('tag_mapping_tag_placeholder')}
            filterPlaceholder={t('tag_mapping_filter')}
            noResultsLabel={t('tag_mapping_no_results')}
          />
          <button
            onClick={handleAdd}
            disabled={!newTerm.trim() || !newTag}
            title={t('tag_mapping_add')}
            className="text-text-tertiary hover:text-text-primary disabled:opacity-40"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
