// ─── ON's instructions in the dossier ZIP ────────────────────
//
// The dossier's instructions (dialogue, report) live in ON's local base:
// ZN's export:hooks / import:hooks carry them with the dossier archive, so
// they come back when the dossier is imported elsewhere.

import { getDialoguePrefs, saveDialoguePrefs } from '../db/neuroneDb.ts';

/** File of the archive holding the instructions */
export const PREFS_FILE = 'oneneurone/prefs.json';
const FORMAT = 1;

interface PrefsFile {
  format: number;
  instructions?: string;
  reportInstructions?: string;
}

/** Subset of JSZip the hooks use */
export interface PrefsZip {
  file(name: string, data: string): unknown;
  file(name: string): { async(type: 'string'): Promise<string> } | null;
}

/** Writes the dossier's instructions, when it has any */
export async function exportPrefs(zip: PrefsZip, dossierId: string): Promise<void> {
  const prefs = await getDialoguePrefs(dossierId);
  const instructions = prefs?.instructions?.trim() ? prefs.instructions : undefined;
  const reportInstructions = prefs?.reportInstructions?.trim() ? prefs.reportInstructions : undefined;
  if (!instructions && !reportInstructions) return;
  const file: PrefsFile = { format: FORMAT, instructions, reportInstructions };
  zip.file(PREFS_FILE, JSON.stringify(file));
}

/** Reads them back into the imported dossier; one with its own keeps them */
export async function importPrefs(zip: PrefsZip, dossierId: string): Promise<void> {
  const entry = zip.file(PREFS_FILE);
  if (!entry) return;
  let parsed: Partial<PrefsFile>;
  try {
    parsed = JSON.parse(await entry.async('string')) as Partial<PrefsFile>;
  } catch {
    return;
  }
  if (parsed.format !== FORMAT) return;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const before = await getDialoguePrefs(dossierId);
  await saveDialoguePrefs({
    dossierId,
    instructions: before?.instructions?.trim() ? before.instructions : text(parsed.instructions),
    reportInstructions: before?.reportInstructions?.trim() ? before.reportInstructions : text(parsed.reportInstructions),
  });
}
