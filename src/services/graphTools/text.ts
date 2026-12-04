// ─── Text normalization for graph tools ─────────────────────
//
// Pure helpers (no DOM, no store): the graph tools may run in a Worker.

/** Lowercase, without accents, punctuation folded to spaces */
export function normalizeText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`"«»“”_\-./,;:()[\]{}!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Identifier form of a value: what stays comparable across spellings of a
 * phone number, an IBAN or a plate ("06 12-34" and "061234"). Null when the
 * value is too short to identify anything.
 */
export function normalizeIdentifier(s: string): string | null {
  const compact = s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[\s.\-_/()]+/g, '');
  if (compact.length < 5) return null;
  // Only meaningful when the value carries digits (phone, IBAN, plate, id number) or is an email
  if (!/\d/.test(compact) && !compact.includes('@')) return null;
  // French phone numbers: +33 6… and 06… are the same line
  if (/^\+?33\d{9}$/.test(compact)) return '0' + compact.slice(-9);
  return compact.replace(/^\+/, '');
}

/** Cut a text to `max` characters, marking the cut */
export function truncateText(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1).trimEnd() + '…';
}
