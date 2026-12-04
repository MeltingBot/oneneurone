// ─── Prompt template loader ─────────────────────────────────
//
// Loads Markdown prompt files from prompts/ directory.
// Uses Vite's import.meta.glob for bundling.
// Interpolates {{VARIABLE}} placeholders.
//
// In plugin builds, prompts are deflate-compressed (prefixed "Z:").
// In dev/workspace builds, prompts are plain text.

// ─── Prompt decryption ──────────────────────────────────────
// Mirrors the key derivation in vite.config.plugin.ts.
// Seeds look like version/config constants when minified.
const _PS = [0x6e657572, 0x6f6e6531, 0x7a65726f, 0x41495f4f, 0x4e455f50, 0x524f4d50, 0x54535f56, 0x32303235];

function _dk(): Uint8Array {
  const k = new Uint8Array(32);
  let h = 0x811c9dc5;
  for (let i = 0; i < 32; i++) {
    h ^= _PS[i % _PS.length];
    h = Math.imul(h, 0x01000193);
    h ^= (i * 0x9e3779b9);
    k[i] = (h >>> (i % 4) * 8) & 0xff;
  }
  return k;
}

function _xc(data: Uint8Array, key: Uint8Array): Uint8Array {
  const o = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) o[i] = data[i] ^ key[i % key.length];
  return o;
}

const _pk = _dk(); // derive once at module load

const _inflateCache = new Map<string, Promise<string>>();

/** Decrypt (XOR) + inflate a base64-encoded encrypted+compressed prompt. */
function _decryptInflate(b64: string): Promise<string> {
  let cached = _inflateCache.get(b64);
  if (!cached) {
    const encrypted = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const compressed = _xc(encrypted, _pk);
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    writer.write(compressed as unknown as ArrayBuffer);
    writer.close();
    cached = new Response(ds.readable).text();
    _inflateCache.set(b64, cached);
  }
  return cached;
}

/** Inflate a base64-encoded deflate-compressed prompt (legacy "Z:" format). */
function _inflateAsync(b64: string): Promise<string> {
  let cached = _inflateCache.get(b64);
  if (!cached) {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    writer.write(bytes as unknown as ArrayBuffer);
    writer.close();
    cached = new Response(ds.readable).text();
    _inflateCache.set(b64, cached);
  }
  return cached;
}

import { getHostAPI } from '../hostAPI.ts';
import { todayLocal } from '../utils/dateFormat.ts';

const LANG_NAMES: Record<string, string> = {
  fr: 'français', en: 'English', es: 'español', de: 'Deutsch',
  ca: 'català', eu: 'euskara', it: 'italiano', pl: 'polski',
  pt: 'português', ua: 'українська', nl: 'Nederlands',
};

export function getInterfaceLang(): string {
  try {
    const code = getHostAPI().i18n.language?.slice(0, 2) ?? 'fr';
    return LANG_NAMES[code] ?? code;
  } catch {
    return 'français';
  }
}

/**
 * Returns a t() function bound to the 'neurone' namespace and the current interface language.
 * For use in services (non-React). Supports i18next interpolation: t('key', { var: 'value' }).
 */
export function getServiceT(): (key: string, vars?: Record<string, string | number>) => string {
  try {
    return getHostAPI().i18n.getFixedT(null, 'neurone');
  } catch {
    // Fallback: return key as-is
    return (key: string) => key;
  }
}

const promptModules = import.meta.glob('/prompts/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

// Build cache from eager imports (inflate if plugin build)
const promptCache = new Map<string, string>();
let _ready: Promise<void> | null = null;

function _initPrompts(): Promise<void> {
  if (_ready) return _ready;
  const tasks: Promise<void>[] = [];
  for (const [path, raw] of Object.entries(promptModules)) {
    const name = path.replace('/prompts/', '').replace('.md', '');
    if (raw.startsWith('E:')) {
      // Encrypted + compressed (plugin build)
      tasks.push(_decryptInflate(raw.slice(2)).then(text => { promptCache.set(name, text); }));
    } else if (raw.startsWith('Z:')) {
      // Compressed only (legacy)
      tasks.push(_inflateAsync(raw.slice(2)).then(text => { promptCache.set(name, text); }));
    } else {
      // Plain text (dev/workspace build)
      promptCache.set(name, raw);
    }
  }
  _ready = Promise.all(tasks).then(() => {});
  return _ready;
}

// Start inflation immediately on module load
_initPrompts();

/**
 * Ensure all compressed prompts are inflated.
 * Call this before using loadPrompt/getPrompt in async contexts.
 */
export async function ensurePromptsReady(): Promise<void> {
  await _initPrompts();
}

/**
 * Load a prompt template by name (without .md extension).
 * Throws if prompt not found.
 */
export function loadPrompt(name: string): string {
  const content = promptCache.get(name);
  if (!content) {
    throw new Error(
      `Prompt not found: ${name}. Available: ${[...promptCache.keys()].join(', ')}`,
    );
  }
  return content;
}

/**
 * Replace {{VARIABLE}} placeholders in a template.
 */
export function interpolatePrompt(
  template: string,
  vars: Record<string, string>,
): string {
  let result = template;
  for (const [key, value] of Object.entries(vars)) {
    result = result.replaceAll(`{{${key}}}`, value);
  }
  return result;
}

/**
 * Load and interpolate a prompt in one call.
 * In plugin builds, call ensurePromptsReady() first in async context.
 */
export function getPrompt(
  name: string,
  vars: Record<string, string> = {},
): string {
  const template = loadPrompt(name);
  // Auto-inject interface language if not explicitly provided
  if (!vars.LANG) {
    vars = { ...vars, LANG: getInterfaceLang() };
  }
  // Models otherwise assume their training cutoff year is "today"
  if (!vars.TODAY) {
    vars = { ...vars, TODAY: todayLocal() };
  }
  return interpolatePrompt(template, vars);
}
