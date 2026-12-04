// ─── OneNeurone Entry Point ──────────────────────────────────
//
// Wraps ZN's App: initializes the plugin then mounts the app.
// This is the Vite entry point for ON development.

// Polyfill crypto.randomUUID for non-secure contexts (HTTP LAN dev)
if (typeof crypto !== 'undefined' && !crypto.randomUUID) {
  crypto.randomUUID = () =>
    '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c: string) =>
      (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16),
    ) as `${string}-${string}-${string}-${string}-${string}`;
}

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// ZN's i18n — initialized asynchronously (only the active language is loaded)
import { initI18n } from 'zeroneurone-app/src/i18n.ts';

// Import ON's styles (wraps ZN's CSS + adds @source for Tailwind v4)
import './index.css';

// ZN's App component
import App from 'zeroneurone-app/src/App.tsx';

// External plugin loader (ZN v2.15+)
import { loadExternalPlugins } from 'zeroneurone-app/src/services/pluginLoaderService.ts';

// ON plugin (modals are rendered inside CortexToggle, registered via header:right)
import { initOneNeurone } from './plugin.ts';

// Wrapper — modals live inside CortexToggle (always mounted via header:right slot)
function OneNeuroneApp() {
  return <App />;
}

// i18n first: plugins call api.i18n.addResourceBundle() while registering, and
// i18next only exposes it once init() has run. Then ON + external plugins, then mount.
initI18n()
  .then(() => Promise.all([initOneNeurone(), loadExternalPlugins()]))
  .then(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <OneNeuroneApp />
      </StrictMode>,
    );
  });
