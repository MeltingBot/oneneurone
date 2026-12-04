// ─── Element size fitted to its label ───────────────────────
//
// ZN sizes an element from its label but caps it (280px wide rectangle, 150px
// shapes) and clamps the label to the lines that fit: a long extracted name
// ends in "…". These helpers mirror ZN's rendering (utils/elementDimensions.ts
// and ElementNode.tsx) to find dimensions that show the whole label.
// Estimates only: no DOM measurement, the plugin may run before the canvas.

const SIZE_MAP: Record<string, number> = { small: 40, medium: 56, large: 72 };
const FONT_SIZE_PX: Record<string, number> = { xs: 8, sm: 12, md: 14, lg: 18, xl: 22 };

/** Upper bounds: beyond, a label is better read in the detail panel. */
const MAX_RECT_WIDTH = 360;
const MAX_SHAPE_SIDE = 240;

interface VisualLike {
  shape?: string;
  size?: string | number;
  fontSize?: string;
  customWidth?: number;
  customHeight?: number;
}

/** Greedy word wrap: number of lines a label takes at `charsPerLine`. */
export function countLines(label: string, charsPerLine: number): number {
  const cpl = Math.max(1, Math.floor(charsPerLine));
  let lines = 1;
  let used = 0;
  for (const word of label.trim().split(/\s+/)) {
    if (!word) continue;
    // A word longer than a line is broken (word-break: break-word)
    const len = word.length;
    if (used === 0) {
      lines += Math.ceil(len / cpl) - 1;
      used = len % cpl || cpl;
    } else if (used + 1 + len <= cpl) {
      used += 1 + len;
    } else {
      lines += Math.ceil(len / cpl);
      used = len % cpl || cpl;
    }
  }
  return lines;
}

/** ZN's default dimensions (utils/elementDimensions.ts, no image). */
function znDefault(shape: string, base: number, label: string): { width: number; height: number } {
  const textWidth = label.length * 7 + 24;
  switch (shape) {
    case 'rectangle':
      return { width: Math.min(Math.max(textWidth * 1.2, 120), 280), height: Math.max(base * 0.5, 40) };
    case 'square': {
      const s = Math.max(base, 60);
      return { width: s, height: s };
    }
    case 'circle': {
      const s = Math.min(Math.max(textWidth * 0.8, base, 50), 150);
      return { width: s, height: s };
    }
    case 'diamond': {
      const s = Math.min(Math.max(textWidth * 0.9, base, 60), 150);
      return { width: s, height: s };
    }
    case 'hexagon': {
      const s = Math.min(Math.max(textWidth * 0.85, base, 55), 150);
      return { width: s, height: s };
    }
    default:
      return { width: base, height: base };
  }
}

/** Whether the whole label shows in a `width`×`height` element of this shape. */
function fits(label: string, shape: string, width: number, height: number, fontPx: number): boolean {
  const charWidth = fontPx * 0.65; // font-medium, uppercase-heavy names
  const lineHeight = fontPx * 1.25;
  let textWidth: number;
  let maxLines: number;
  if (shape === 'diamond') {
    // ElementNode's counter-rotated text box
    const s = Math.min(width, height) - 8;
    textWidth = s * 0.85;
    maxLines = Math.floor((s * Math.SQRT2 - textWidth) / lineHeight);
  } else {
    // Round shapes clip the corners of the text block
    const usable = shape === 'circle' ? 0.72 : shape === 'hexagon' ? 0.8 : 1;
    textWidth = width * usable - 20;
    maxLines = Math.min(Math.floor(height / 16), Math.floor((height * usable) / lineHeight));
  }
  if (textWidth <= 0 || maxLines < 1) return false;
  return countLines(label, textWidth / charWidth) <= maxLines;
}

/**
 * Custom dimensions showing the whole label, or null when ZN's own sizing
 * already does (or the element was resized by hand).
 */
export function fitLabelDimensions(label: string, visual: VisualLike): { customWidth: number; customHeight: number } | null {
  if (!label.trim() || (visual.customWidth && visual.customHeight)) return null;
  const shape = visual.shape ?? 'rectangle';
  const base = typeof visual.size === 'number' ? visual.size : SIZE_MAP[visual.size ?? 'medium'] ?? 56;
  const fontPx = FONT_SIZE_PX[visual.fontSize ?? 'sm'] ?? 12;
  const start = znDefault(shape, base, label);
  if (fits(label, shape, start.width, start.height, fontPx)) return null;

  if (shape === 'rectangle') {
    // Widen first (up to 3 lines), then grow in height
    for (let width = Math.ceil(start.width); width <= MAX_RECT_WIDTH; width += 20) {
      for (let height = Math.ceil(start.height); height <= start.height + 16 * 2; height += 16) {
        if (fits(label, shape, width, height, fontPx)) return { customWidth: width, customHeight: height };
      }
    }
    for (let height = Math.ceil(start.height) + 48; height <= 400; height += 16) {
      if (fits(label, shape, MAX_RECT_WIDTH, height, fontPx)) return { customWidth: MAX_RECT_WIDTH, customHeight: height };
    }
    return { customWidth: MAX_RECT_WIDTH, customHeight: 400 };
  }

  for (let side = Math.ceil(start.width) + 8; side <= MAX_SHAPE_SIDE; side += 8) {
    if (fits(label, shape, side, side, fontPx)) return { customWidth: side, customHeight: side };
  }
  return { customWidth: MAX_SHAPE_SIDE, customHeight: MAX_SHAPE_SIDE };
}
