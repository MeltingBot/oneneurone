import { useEffect, useState } from 'react';
import { getHostAPI } from '../hostAPI.ts';
import { getQueryScopeSummary } from '../services/contextBuilderService.ts';

/**
 * What the open tab, the ZN filters and the query send to the Neurone, kept
 * up to date (null: nothing narrows the views, the whole dossier is sent).
 */
export function useQueryScope(dossierId: string): { elements: number; links: number } | null {
  const [queryScope, setQueryScope] = useState(() => getQueryScopeSummary(dossierId));
  useEffect(() => {
    const { useQueryStore, useDossierStore, useViewStore, useTabStore } = getHostAPI().stores;
    const update = () => setQueryScope(getQueryScopeSummary(dossierId));
    update();
    const unsubs: (() => void)[] = [];
    if (useQueryStore) unsubs.push(useQueryStore.subscribe(update));
    // The filters panel narrows the views too (ZN 2.71+)
    if (getHostAPI().filterOutcome) {
      unsubs.push(useViewStore.subscribe((s: any, prev: any) => {
        if (s.filters !== prev.filters || s.hiddenElementIds !== prev.hiddenElementIds) update();
      }));
    }
    if (useTabStore) {
      unsubs.push(useTabStore.subscribe((s: any, prev: any) => {
        if (s.activeTabId !== prev.activeTabId || s.memberSet !== prev.memberSet) update();
      }));
    }
    unsubs.push(useDossierStore.subscribe((s: any, prev: any) => {
      if (s.elements !== prev.elements || s.links !== prev.links) update();
    }));
    return () => unsubs.forEach((unsub) => unsub());
  }, [dossierId]);
  return queryScope;
}
