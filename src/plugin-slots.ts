// ─── OneNeurone Slot Registration ────────────────────────────
//
// Shared registration logic used by both:
//   - plugin.ts (workspace mode)
//   - plugin-external.ts (external plugin mode)
//
// Uses hostAPI bridge — NO direct ZN imports here.

import { getHostAPI } from './hostAPI.ts';

import { CortexToggle } from './components/CortexToggle.tsx';
import { CortexPanel } from './components/CortexPanel.tsx';
import { ReportAssist } from './components/ReportAssist.tsx';
import { ReportSectionAssist } from './components/ReportSectionAssist.tsx';
import { GlobalOverlay } from './components/GlobalOverlay.tsx';
import { HomeActions } from './components/HomeActions.tsx';
import { useNeuroneStore } from './stores/neuroneStore.ts';
import { neuroneDb, initNeuroneDbEncryption } from './db/neuroneDb.ts';
import { aggregateTexts } from './services/extractionService.ts';
import type { NeuroneFeature } from './types/neurone.ts';

import frLocale from './locales/fr.json';
import enLocale from './locales/en.json';
import esLocale from './locales/es.json';
import deLocale from './locales/de.json';
import caLocale from './locales/ca.json';
import euLocale from './locales/eu.json';
import itLocale from './locales/it.json';
import plLocale from './locales/pl.json';
import ptLocale from './locales/pt.json';
import uaLocale from './locales/ua.json';
import nlLocale from './locales/nl.json';

import type { ContextMenuExtension } from 'zeroneurone-app/src/types/plugins.ts';

import { EXTRACTION_SERVICE, readerSource, type ReaderDocument } from './services/passageService.ts';
import { setRequestGateHost } from './services/requestGate.ts';
import { loadLockedProvider, CROSS_ANALYSIS_ENABLED } from './edition.ts';
import { exportPrefs, importPrefs, type PrefsZip } from './services/prefsTransfer.ts';

const PLUGIN_ID = 'oneneurone';

export async function registerSlots(): Promise<void> {
  const api = getHostAPI();

  // ─── Re-registration guard ────────────────────────────────
  // registerSlots() peut tourner plusieurs fois (HMR en dev workspace,
  // rechargement du plugin). Le registre ZN fait un simple append, donc
  // on retire d'abord nos extensions precedentes. Les composants sont
  // marques via une propriete traceur ; les extensions objet portent
  // deja pluginId.
  const isOurs = (p: any) =>
    p != null && (p.neuronePlugin === PLUGIN_ID || p.pluginId === PLUGIN_ID);
  const replaceInSlot = (slot: string, ext: any) => {
    ext.neuronePlugin = PLUGIN_ID;
    api.unregisterPlugin?.(slot, isOurs);
    api.registerPlugin(slot, ext, PLUGIN_ID);
  };

  // The dossier's instructions (dialogue, report) go with its ZIP
  replaceInSlot('export:hooks', {
    name: PLUGIN_ID,
    pluginId: PLUGIN_ID,
    onExport: (zip: PrefsZip, dossierId: string) => exportPrefs(zip, dossierId),
  });
  replaceInSlot('import:hooks', {
    name: PLUGIN_ID,
    pluginId: PLUGIN_ID,
    onImport: (zip: PrefsZip, dossierId: string) => importPrefs(zip, dossierId),
  });

  // Requests to a model: refused while the host suspends writes, reported to
  // its event bus (see services/requestGate.ts)
  setRequestGateHost({
    writeLock: () => api.writeLock?.current() ?? null,
    emit: (type, dossierId, meta) => api.events?.emit?.(type, dossierId, meta),
    currentDossierId: () => api.stores.useDossierStore?.getState?.().currentDossier?.id,
    blockedMessage: (reason) => api.i18n.t('neurone:request_blocked', { reason }),
  });

  // Locked build: the only provider is described by the host
  await loadLockedProvider(api.basePath ?? '/');

  // Open separate database
  await neuroneDb.open();

  // Brancher le chiffrement ZN si disponible (ZN 2.16+)
  if (api.encryption) {
    initNeuroneDbEncryption(api.encryption);
  }

  // Init crypto key + hydrate synapse config
  await useNeuroneStore.getState().hydrateSynapseConfig();

  // Register i18n namespace
  api.i18n.addResourceBundle('fr', 'neurone', frLocale, true, true);
  api.i18n.addResourceBundle('en', 'neurone', enLocale, true, true);
  api.i18n.addResourceBundle('es', 'neurone', esLocale, true, true);
  api.i18n.addResourceBundle('de', 'neurone', deLocale, true, true);
  api.i18n.addResourceBundle('ca', 'neurone', caLocale, true, true);
  api.i18n.addResourceBundle('eu', 'neurone', euLocale, true, true);
  api.i18n.addResourceBundle('it', 'neurone', itLocale, true, true);
  api.i18n.addResourceBundle('pl', 'neurone', plLocale, true, true);
  api.i18n.addResourceBundle('pt', 'neurone', ptLocale, true, true);
  api.i18n.addResourceBundle('ua', 'neurone', uaLocale, true, true);
  api.i18n.addResourceBundle('nl', 'neurone', nlLocale, true, true);

  // ─── Home page card (re-registered on language change) ─
  const FEATURE_I18N: Record<NeuroneFeature, string> = {
    dialogue: 'neurone:dialogue',
    extraction: 'neurone:extraction',
    impulses: 'neurone:impulses',
    reports: 'neurone:generation',
    cross_analysis: 'neurone:cross_analysis',
  };

  const registerCard = () => {
    api.unregisterPlugin('home:card', (p: any) => p.id === 'oneneurone');
    const enabled = (Object.keys(FEATURE_I18N) as NeuroneFeature[])
      .filter((f) => f !== 'cross_analysis' || CROSS_ANALYSIS_ENABLED);
    api.registerPlugin('home:card', {
      id: 'oneneurone',
      name: 'OneNeurone',
      description: api.i18n.t('neurone:banner_tagline'),
      icon: 'Brain',
      version: __ON_VERSION__,
      license: 'EUPL-1.2',
      docUrl: 'https://doc.oneneurone.com',
      features: enabled.map((f) => api.i18n.t(FEATURE_I18N[f])),
      onConfigure: () => {
        useNeuroneStore.getState().setShowSynapseConfig(true);
      },
      actions: [
        {
          label: api.i18n.t('neurone:about_title'),
          icon: 'Info',
          onClick: () => {
            useNeuroneStore.getState().setShowAbout(true);
          },
        },
      ],
    });
  };
  registerCard();
  api.i18n.on('languageChanged', registerCard);

  // ─── Global overlay (modals, always mounted via app:global — ZN 2.15.4+) ─
  replaceInSlot('app:global', GlobalOverlay);

  // ─── Home page toolbar (hidden on landing, visible on investigations list) ─
  replaceInSlot('home:actions', HomeActions);

  // ─── Header toggle ──────────────────────────────────────
  replaceInSlot('header:right', CortexToggle);

  // ─── Cortex panel (dynamic: registered only in mode one) ─
  //
  // Workspace mode: unregisterPlugin is available → register / unregister on mode toggle.
  // External mode: unregisterPlugin is NOT in pluginAPI → register once, panel
  //   self-hides via mode check inside CortexPanel (tab remains visible but
  //   renders an empty state encouraging activation).

  const cortexExtension = {
    id: 'cortex',
    label: 'Cortex',
    icon: 'Brain',
    component: CortexPanel,
    pluginId: PLUGIN_ID,
  };
  let cortexRegistered = false;

  const removeCortex = () => {
    if (!cortexRegistered) return;
    api.unregisterPlugin('panel:right', (p: any) => p === cortexExtension || p.id === 'cortex');
    cortexRegistered = false;
  };

  const addCortex = () => {
    if (cortexRegistered) return;
    // Retire un eventuel onglet residuel d'une execution precedente de registerSlots
    api.unregisterPlugin?.('panel:right', (p: any) => p === cortexExtension || p.id === 'cortex');
    api.registerPlugin('panel:right', cortexExtension);
    cortexRegistered = true;
  };

  if (useNeuroneStore.getState().mode === 'one') {
    addCortex();
  }
  let prevMode = useNeuroneStore.getState().mode;
  useNeuroneStore.subscribe((state) => {
    if (state.mode === prevMode) return;
    prevMode = state.mode;
    if (state.mode === 'one') {
      addCortex();
    } else {
      removeCortex();
    }
  });

  // ─── Context menu actions ───────────────────────────────
  const isVisible = () => useNeuroneStore.getState().mode === 'one';

  // Describe elements the way the graph context does: label + short id
  // (last 6 chars). A full UUID never appears in the context, so the LLM
  // could not match it — and the scoped search only matches on labels.
  const describeElements = (ids: string[]): string => {
    const elements: any[] = api.stores.useDossierStore.getState().elements;
    const byId = new Map<string, any>(elements.map((e: any) => [e.id, e]));
    return ids
      .map((id) => {
        const label = byId.get(id)?.label?.trim();
        const shortId = id.slice(-6);
        return label ? `"${label}" (id: ${shortId})` : `id: ${shortId}`;
      })
      .join(', ');
  };

  // Context menu actions write into the Cortex panel: bring its tab forward,
  // otherwise the result lands in a tab the user is not looking at.
  const showCortex = () => {
    try {
      api.stores.useUIStore?.getState().setSidePanelTab('cortex');
    } catch (err) {
      console.warn('[OneNeurone] Cannot open Cortex panel', err);
    }
  };

  const contextMenuActions: ContextMenuExtension[] = [
    {
      id: 'neurone-ask',
      get label() { return api.i18n.t('neurone:ask_neurone'); },
      icon: 'MessageSquare',
      pluginId: PLUGIN_ID,
      action: (ctx) => {
        const store = useNeuroneStore.getState();
        store.setCortexTab('dialogue');
        showCortex();
        store.setPendingPrompt(
          `Que peux-tu me dire sur les elements: ${describeElements(ctx.elementIds)} ?`,
        );
      },
      visible: (ctx) => isVisible() && ctx.elementIds.length > 0,
    },
    {
      id: 'neurone-summarize',
      get label() { return api.i18n.t('neurone:summarize_notes'); },
      icon: 'FileText',
      pluginId: PLUGIN_ID,
      action: (ctx) => {
        const store = useNeuroneStore.getState();
        store.setCortexTab('dialogue');
        showCortex();
        store.setPendingPrompt(
          `Resume les notes de l'element ${describeElements([ctx.elementIds[0]])}`,
        );
      },
      visible: (ctx) =>
        isVisible() && ctx.elementIds.length === 1 && ctx.hasTextAssets,
    },
    {
      id: 'neurone-explain',
      get label() { return api.i18n.t('neurone:explain_connections'); },
      icon: 'Network',
      pluginId: PLUGIN_ID,
      action: (ctx) => {
        const store = useNeuroneStore.getState();
        store.setCortexTab('dialogue');
        showCortex();
        store.setPendingPrompt(
          `Explique les connexions de l'element ${describeElements([ctx.elementIds[0]])}`,
        );
      },
      visible: (ctx) => isVisible() && ctx.elementIds.length === 1,
    },
  ];

  // Extraction context menu
  contextMenuActions.push({
    id: 'neurone-extract',
    get label() { return api.i18n.t('neurone:extract_entities'); },
    icon: 'Scan',
    separator: true,
    pluginId: PLUGIN_ID,
    action: (ctx) => {
      const store = useNeuroneStore.getState();
      const source = aggregateTexts(ctx.elementIds);
      if (source.texts.length === 0) return;
      store.requestExtractionSource(source);
      store.setCortexTab('extraction');
      showCortex();
    },
    visible: (ctx) => isVisible() && ctx.elementIds.length > 0,
  });

  api.unregisterPlugin?.('contextMenu:element', isOurs);
  api.registerPlugins('contextMenu:element', contextMenuActions);

  // ─── Extraction for MarkNeurone's reader (ZN 2.64+) ─────
  // The reader hands a document (or a selection) over; the result shows in
  // the Cortex panel, where the analyst accepts as usual.
  if (api.features?.pluginServices && api.pluginServices) {
    const handle = api.pluginServices.provide(EXTRACTION_SERVICE, {
      version: 1,
      isAvailable: () => isVisible(),
      extract: (req: { dossierId: string; documents: ReaderDocument[] }) => {
        if (!isVisible()) return;
        const source = readerSource(req?.documents ?? []);
        if (source.texts.length === 0) return;
        const store = useNeuroneStore.getState();
        // A new document from the reader replaces the previous results, after
        // confirmation when some of them are still pending.
        store.requestExtractionSource(source);
        store.setCortexTab('extraction');
        showCortex();
      },
    });
    // Mode changed: MarkNeurone shows or hides its buttons.
    let prevMode = useNeuroneStore.getState().mode;
    useNeuroneStore.subscribe((state) => {
      if (state.mode === prevMode) return;
      prevMode = state.mode;
      handle.changed();
    });
  }

  // ─── Keyboard shortcut ──────────────────────────────────
  api.unregisterPlugin?.('keyboard:shortcuts', isOurs);
  api.registerPlugin('keyboard:shortcuts', {
    keys: 'ctrl+shift+n',
    action: () => {
      const store = useNeuroneStore.getState();
      if (store.mode === 'zero') {
        if (store.synapseConfig) store.setMode('one');
      } else {
        store.setMode('zero');
      }
    },
    description: 'Toggle Neurone mode',
    scope: 'global',
    pluginId: PLUGIN_ID,
  });

  // ─── Report assistance ────────────────────────────────────
  replaceInSlot('report:toolbar', ReportAssist);
  replaceInSlot('report:sectionActions', ReportSectionAssist);
}
