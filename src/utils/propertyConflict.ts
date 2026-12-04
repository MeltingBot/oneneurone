// ─── Property conflict ──────────────────────────────────────
//
// Two elements can share a name and still be different objects: two people
// called "Jean Martin", two "Facture" documents. Their properties tell them
// apart. Used to keep such pairs out of the duplicate checks.

import { formatPropertyValue } from './dateFormat.ts';

/** Properties as key → displayed value (ZN array form or plain object), empty values left out. */
export function normalizeProps(raw: any): Record<string, string> {
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const p of raw) {
      if (p.value != null && p.value !== '') {
        out[p.key] = String(formatPropertyValue(p));
      }
    }
    return out;
  }
  if (raw && typeof raw === 'object') {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v != null && v !== '') out[k] = typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    return out;
  }
  return {};
}

/** Lowercase, no accents, letters and digits only: "06 12-34" = "061234". */
const fold = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Tracking properties (where and when the data was collected, how reliable,
 * notes) differ between two imports of the same object: they tell nothing
 * apart.
 */
const TRACKING_KEY = /source|collect|import|extract|confian|fiab|credib|ajout|added|creat|modif|update|maj|statut|status|note|comment|remarq|verif/;

function comparableProps(el: any): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(normalizeProps(el?.properties))) {
    const key = fold(k);
    if (!key || TRACKING_KEY.test(key)) continue;
    const value = fold(v);
    if (value) out.set(key, value);
  }
  return out;
}

/**
 * True when the two elements have a property in common (same name) with
 * different values: not the same object, whatever their names. Values are
 * compared without spaces, punctuation, accents or case; tracking
 * properties (source, collection date, reliability…) are ignored.
 */
export function propertiesConflict(a: any, b: any): boolean {
  const pa = comparableProps(a);
  if (pa.size === 0) return false;
  const pb = comparableProps(b);
  for (const [key, value] of pa) {
    const other = pb.get(key);
    if (other !== undefined && other !== value) return true;
  }
  return false;
}
