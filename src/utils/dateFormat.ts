// ─── Date formatting for LLM context ────────────────────────
//
// ZN stores a whole-day date as local midnight (e.g. 2026-09-18 00:00 in
// Paris = 2026-09-17T22:00Z). toISOString() would hand the LLM the previous
// day, so dates sent to a model are always formatted in local time.
// Counterpart of parseDate() in extractionService.ts.

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function toDate(v: unknown): Date | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/** "YYYY-MM-DD" in local time. */
export function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** "YYYY-MM-DD HH:mm" in local time, or in `timeZone` (IANA) when given. */
export function formatLocalDateTime(d: Date, timeZone?: string): string {
  if (timeZone) {
    try {
      // sv-SE formats as "YYYY-MM-DD HH:mm"
      return new Intl.DateTimeFormat('sv-SE', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(d);
    } catch {
      // Unknown zone: fall back to local time
    }
  }
  return `${formatLocalDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Today's date, "YYYY-MM-DD" in local time. */
export function todayLocal(): string {
  return formatLocalDate(new Date());
}

/**
 * Property value as sent to the LLM. `date` → day, `datetime` → day + time,
 * any other Date → day. Accepts Date objects (store) or ISO strings (import).
 */
export function formatPropertyValue(p: {
  value: unknown;
  type?: string;
  timeZone?: string;
}): string | number | boolean | null {
  const v = p.value;
  if (v == null) return null;
  const isDateType = p.type === 'date' || p.type === 'datetime';
  if (v instanceof Date || (isDateType && typeof v === 'string')) {
    const d = toDate(v);
    if (!d) return typeof v === 'string' ? v : null;
    return p.type === 'datetime' ? formatLocalDateTime(d, p.timeZone) : formatLocalDate(d);
  }
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v);
}
