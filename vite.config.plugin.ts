// ─── Vite config: External Plugin Build ─────────────────────
//
// Produces a single ESM file (dist-plugin/oneneurone.js) that can
// be dropped into ZN's dist/plugins/ directory.
//
// Usage:  vite build --config vite.config.plugin.ts
//
// Key decisions:
//   - Entry: src/plugin-external.ts  (exports register(api))
//   - React/ReactDOM: externalised → resolved from globalThis
//     (ZN sets globalThis.React/ReactDOM before loading plugins)
//   - Dexie: externalised → resolved from host (ZN 2.15.4+)
//   - ZN imports: all stripped (type-only) or routed through hostAPI
//   - CSS: embedded (Tailwind classes already in host, but ON-specific
//     styles are minimal — inline them to keep single-file output)

import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { build as esbuildBuild } from 'esbuild';

// ─── Prompt encryption key derivation ────────────────────────
// Derives a 32-byte key from scattered seed values via FNV-1a mixing.
// Same algorithm is replicated in promptsLibrary.ts for runtime decryption.
// The seeds look like version/config constants when minified.
const _PROMPT_SEEDS = [0x6e657572, 0x6f6e6531, 0x7a65726f, 0x41495f4f, 0x4e455f50, 0x524f4d50, 0x54535f56, 0x32303235];

function _derivePromptKey(): Uint8Array {
  const key = new Uint8Array(32);
  let h = 0x811c9dc5; // FNV-1a offset basis
  for (let i = 0; i < 32; i++) {
    h ^= _PROMPT_SEEDS[i % _PROMPT_SEEDS.length];
    h = Math.imul(h, 0x01000193); // FNV-1a prime
    h ^= (i * 0x9e3779b9); // golden ratio mixing
    key[i] = (h >>> (i % 4) * 8) & 0xff;
  }
  return key;
}

function _xorCipher(data: Uint8Array, key: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    out[i] = data[i] ^ key[i % key.length];
  }
  return out;
}

// ─── Prompt deflate + encrypt plugin ─────────────────────────
// Intercepts ?raw imports of prompts/*.md at build time.
// Pipeline: UTF-8 → deflate → XOR encrypt → base64 → prefix "E:".
// Decrypted at runtime by promptsLibrary.ts (XOR → DecompressionStream).
function promptDeflate(): Plugin {
  const key = _derivePromptKey();

  return {
    name: 'prompt-deflate',
    enforce: 'pre',
    load(id) {
      const qIdx = id.indexOf('?');
      if (qIdx === -1) return null;
      const filePath = id.slice(0, qIdx);
      const query = id.slice(qIdx);
      if (!query.includes('raw')) return null;
      if (!filePath.endsWith('.md') || !filePath.includes('/prompts/')) return null;

      const content = readFileSync(filePath, 'utf-8');
      const compressed = deflateSync(Buffer.from(content, 'utf-8'));
      const encrypted = _xorCipher(compressed, key);
      return `export default "E:${Buffer.from(encrypted).toString('base64')}"`;
    },
  };
}

// ─── Worker inline plugin ──────────────────────────────────
// In external plugin mode, `new Worker(new URL(...), { type: 'module' })`
// won't resolve because the plugin is loaded from a blob URL.
// This plugin pre-bundles the worker via esbuild and replaces the
// Worker constructor with an inline Blob URL at build time.
function workerInline(): Plugin {
  let transformersBundle = '';
  let glinerBundle = '';

  return {
    name: 'worker-inline',
    enforce: 'pre',

    async buildStart() {
      // No in-browser model in a locked build: nothing to bundle
      if (LOCKED) return;
      // Bundle WebLLM worker — IIFE avoids residual bare imports in Blob Worker.
      // web-llm conditionally requires Node's 'url' module — provide an empty shim.
      const transformersResult = await esbuildBuild({
        entryPoints: ['src/workers/transformersWorker.ts'],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'esnext',
        write: false,
        minify: true,
        alias: { url: 'data:text/javascript,export default {}' },
      });
      transformersBundle = transformersResult.outputFiles[0].text;

      // Bundle GLiNER worker — use IIFE to avoid residual `import url from "url"`
      // that breaks in a Blob Worker (bare specifiers can't resolve)
      const glinerResult = await esbuildBuild({
        entryPoints: ['src/workers/glinerWorker.ts'],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: 'esnext',
        write: false,
        minify: true,
      });
      glinerBundle = glinerResult.outputFiles[0].text;
    },

    transform(code, id) {
      // Match: new Worker(new URL('...', import.meta.url), { type: 'module' })
      // Note: ,? handles the optional trailing comma after the options object
      const pattern = /new Worker\(\s*new URL\([^)]+\)\s*,\s*\{[^}]*\}\s*,?\s*\)/;

      if (id.includes('transformersAdapter') && transformersBundle) {
        if (!pattern.test(code)) return null;
        const replacement = `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(transformersBundle)}], { type: 'text/javascript' })))`;
        return {
          code: code.replace(pattern, () => replacement),
          map: null,
        };
      }

      if (id.includes('glinerAdapter') && glinerBundle) {
        if (!pattern.test(code)) return null;
        const replacement = `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(glinerBundle)}], { type: 'text/javascript' })))`;
        return {
          code: code.replace(pattern, () => replacement),
          map: null,
        };
      }

      return null;
    },
  };
}

// ─── Build options (generic: what a host may leave out) ──────
//
// ON_PROVIDERS=locked     a single OpenAI-compatible provider, described at run
//                         time by plugins/oneneurone.config.json; every other
//                         engine, in-browser models (WebLLM) and local entity
//                         recognition (GLiNER) are left out of the bundle.
// ON_CROSS_ANALYSIS=0     no analysis across several dossiers.
const LOCKED = process.env.ON_PROVIDERS === 'locked';
const CROSS_ANALYSIS = process.env.ON_CROSS_ANALYSIS !== '0';

/** In a locked build, in-browser engines resolve to no-op modules */
function lockedEngines(): Plugin {
  const stubs: [RegExp, string][] = [
    [/\/services\/transformersAdapter(\.ts)?$/, 'src/stubs/webllmDisabled.ts'],
    [/\/services\/glinerAdapter(\.ts)?$/, 'src/stubs/nerDisabled.ts'],
    [/\/services\/glinerService(\.ts)?$/, 'src/stubs/nerDisabled.ts'],
  ];
  return {
    name: 'oneneurone-locked-engines',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!LOCKED || !importer) return null;
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved) return null;
      for (const [pattern, stub] of stubs) {
        if (pattern.test(resolved.id) && !importer.includes('/stubs/')) {
          return this.resolve(`/${stub}`, importer, { skipSelf: true });
        }
      }
      return null;
    },
  };
}

const editionDefines = {
  __ON_PROVIDERS__: JSON.stringify(LOCKED ? 'locked' : 'all'),
  __ON_CROSS_ANALYSIS__: JSON.stringify(CROSS_ANALYSIS),
};

export default defineConfig({
  plugins: [lockedEngines(), promptDeflate(), workerInline(), react(), tailwindcss()],

  build: {
    outDir: 'dist-plugin',
    emptyOutDir: true,

    lib: {
      entry: 'src/plugin-external.ts',
      formats: ['es'],
      fileName: () => 'oneneurone.js',
    },

    rollupOptions: {
      external: ['react', 'react-dom', 'react/jsx-runtime', 'dexie'],
      output: {
        globals: {
          react: 'React',
          'react-dom': 'ReactDOM',
        },
        // Single file — ZN loads the plugin from a blob: URL, so a split
        // chunk (e.g. the dynamic import('jszip')) could never be resolved.
        inlineDynamicImports: true,
      },
    },

    // Inline assets as base64 data URLs (plugin is a single .js file,
    // external asset files can't be resolved via ZN's blob URL loader)
    assetsInlineLimit: 200 * 1024, // 200 KB — covers OneNeurone-256.png (122 KB)
    minify: 'terser',
    sourcemap: false,
    terserOptions: {
      compress: {
        drop_console: true,
        drop_debugger: true,
        passes: 2,
      },
      mangle: {
        properties: {
          // Only mangle internal properties starting with _
          regex: /^_/,
        },
      },
      format: {
        comments: false,
      },
    },
  },

  // Resolve globalThis shim for React in ESM context
  resolve: {
    alias: {
      react: 'react',
      'react-dom': 'react-dom',
    },
  },

  define: {
    // Plugin doesn't need these but some code references them
    __APP_VERSION__: JSON.stringify('plugin'),
    __ON_VERSION__: JSON.stringify(JSON.parse(readFileSync('./package.json', 'utf-8')).version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __GIT_COMMIT__: JSON.stringify('plugin'),
    ...editionDefines,
  },
});
