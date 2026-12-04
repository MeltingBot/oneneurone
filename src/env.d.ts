/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
declare const __ON_VERSION__: string;
declare const __BUILD_TIME__: string;
declare const __GIT_COMMIT__: string;
/** Build option: 'locked' = a single provider described by plugins/oneneurone.config.json */
declare const __ON_PROVIDERS__: 'all' | 'locked';
/** Build option: false = no analysis across several dossiers */
declare const __ON_CROSS_ANALYSIS__: boolean;
