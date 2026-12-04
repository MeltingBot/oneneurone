// ─── Source anchors ─────────────────────────────────────────
//
// Provenance written in the native `source` field of elements, links and
// events: one part per document, one part per line. Fields written before,
// with parts separated by " ; ", are still read. Two forms:
//
//   [Pièce 12](asset:3fa1c2d9)   file document, when ZN renders source links
//                                (features.sourceLinks): a click opens it
//   Pièce 12 [on:3fa1c2d9]       otherwise, and for notes (no file to open)
//
// The key identifies the document, not the graph object: for a file it is the
// start of its SHA-256 (the hash ZN gives its assets), so the same document
// gets the same key whether it was dropped in the panel or attached to the
// dossier, and it survives export/import, where ZN renumbers every object.
// Both forms of the same key are the same document.

const SEPARATOR = '\n';
/** Parts are read on line breaks and on the former " ; " separator. */
const SPLIT_RE = /\r?\n| ; /;
const TOKEN_RE = /\[on:([0-9a-f]{8})\]/;
/** A part that is exactly one asset link, as the plugin writes it. Label syntax as ZN's parser. */
const ASSET_LINK_RE = /^\[((?:[^\]\\]|\\.)+)\]\(asset:([0-9a-f]{8,64})\)$/i;
const ASSET_TARGET_RE = /\]\(asset:([0-9a-f]{8,64})\)/i;
const CONTENT_HASH_RE = /^[0-9a-f]{64}$/i;
/** A passage link written by MarkNeurone: `[PV.pdf p.3](mn:1a2b3c4d)`. */
const PASSAGE_LINK_RE = /^\[((?:[^\]\\]|\\.)+)\]\(mn:([0-9a-f]{8})\)$/i;
const PASSAGE_TARGET_RE = /\]\(mn:([0-9a-f]{8})\)/i;

/** Generic value written when no document label is recorded. */
export const GENERIC_SOURCE = 'neurone:extraction';

/** Short document key: first 8 hex digits of a hash or UUID. */
export function shortKey(hashOrId: string): string {
  return hashOrId.replace(/-/g, '').slice(0, 8).toLowerCase();
}

/** Longest document reference kept. */
export const MAX_REFERENCE = 120;

/** Line breaks and " ; " separate parts and "[on:" starts a token: none may appear in a label or reference. */
export function cleanReference(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').replace(/;/g, ',').replace(/\[on:/gi, '(on:').trim().slice(0, MAX_REFERENCE).trim();
}

/** Escapes a Markdown link label: `\` and `]` (ZN reads `\x` as `x`). */
function escapeLabel(label: string): string {
  return label.replace(/[\\\]]/g, (c) => `\\${c}`);
}

/**
 * Source part for one document. A file (64-hex SHA-256 key) becomes an asset
 * link when `links` is set; anything else gets the `[on:]` token. Without key,
 * the label alone.
 */
export function sourcePart(label: string, key?: string, links = false): string {
  const clean = cleanReference(label) || 'document';
  if (!key) return clean;
  if (links && CONTENT_HASH_RE.test(key)) return `[${escapeLabel(clean)}](asset:${shortKey(key)})`;
  return `${clean} [on:${shortKey(key)}]`;
}

/** Document key of a part (8 hex), from either form; `mn:<8 hex>` for a passage; null for free text. */
function partKey(part: string): string | null {
  const passage = part.match(PASSAGE_TARGET_RE);
  if (passage) return `mn:${passage[1].toLowerCase()}`;
  const link = part.match(ASSET_TARGET_RE);
  if (link) return link[1].slice(0, 8).toLowerCase();
  return part.match(TOKEN_RE)?.[1] ?? null;
}

/** Whether a part is in a form the plugin writes, so it may be rewritten. */
function isPluginPart(part: string, key: string): boolean {
  return ASSET_LINK_RE.test(part) || PASSAGE_LINK_RE.test(part) || part.endsWith(` [on:${key}]`);
}

export interface AppendOptions {
  /**
   * Document keys (8 hex) that now have a passage part: the plugin's part
   * for the whole document is dropped. Text written by hand stays.
   */
  supersede?: string[];
}

/**
 * Appends parts to an existing source, skipping a document already present
 * (same key, in either form; free text compared as is). A part written by the
 * plugin takes the new form and label, e.g. once the document got a reference
 * or ZN renders links; a part edited around its token is left as is. The
 * generic placeholder gives way to the first real part.
 */
export function appendSources(source: string | null | undefined, parts: string[], options: AppendOptions = {}): string {
  const superseded = new Set((options.supersede ?? []).map((k) => k.slice(0, 8).toLowerCase()));
  const current = (source ?? '')
    .split(SPLIT_RE)
    .map((p) => p.trim())
    .filter((p) => p && p !== GENERIC_SOURCE)
    .filter((p) => {
      const key = partKey(p);
      return !(key && superseded.has(key) && isPluginPart(p, key));
    });
  for (const part of parts) {
    const key = partKey(part);
    if (!key) {
      if (!current.includes(part)) current.push(part);
      continue;
    }
    const idx = current.findIndex((p) => partKey(p) === key);
    if (idx < 0) current.push(part);
    else if (isPluginPart(current[idx], key)) current[idx] = part;
  }
  return current.length > 0 ? current.join(SEPARATOR) : (source ?? '').trim() || GENERIC_SOURCE;
}

/** SHA-256 of a file's bytes, hex — same as ZN's asset hash. */
export async function hashFile(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
