// ─── ZIP-based document decompression limits ───────────────
// Applies to DOCX (and future PPTX, XLSX, ODT support).
// Guards against zip bombs that could exhaust browser memory.

/** Max compressed file size: 50 MB */
export const MAX_DOCX_FILE_SIZE = 50 * 1024 * 1024;

/** Max total decompressed size: 200 MB */
export const MAX_DOCX_DECOMPRESSED_SIZE = 200 * 1024 * 1024;

/** Max number of entries in the ZIP archive */
export const MAX_DOCX_ENTRIES = 1_000;

/** Max size of a single file inside the ZIP: 100 MB */
export const MAX_DOCX_SINGLE_FILE_SIZE = 100 * 1024 * 1024;

/** Max compression ratio (decompressed / compressed) */
export const MAX_DOCX_COMPRESSION_RATIO = 100;

export class DocxSizeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocxSizeLimitError';
  }
}
