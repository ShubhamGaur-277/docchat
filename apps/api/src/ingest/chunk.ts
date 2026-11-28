import type { ParsedPage } from "./parse.js";

export interface TextChunk {
  page: number;
  /** Order of this chunk within the document. */
  index: number;
  text: string;
}

/**
 * Splits each page into overlapping chunks of roughly `size` characters,
 * preferring paragraph, then sentence, then word boundaries. Chunks never cross pages,
 * so every chunk can be cited with an exact page number.
 */
export function chunkPages(pages: ParsedPage[], size: number, overlap: number): TextChunk[] {
  if (overlap >= size) throw new Error("overlap must be smaller than size");
  const chunks: TextChunk[] = [];
  for (const { page, text } of pages) {
    for (const piece of splitText(text, size, overlap)) {
      chunks.push({ page, index: chunks.length, text: piece });
    }
  }
  return chunks;
}

export function splitText(text: string, size: number, overlap: number): string[] {
  const clean = text.trim();
  if (clean.length <= size) return clean ? [clean] : [];

  const out: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) end = findBreak(clean, start, end);
    const piece = clean.slice(start, end).trim();
    if (piece) out.push(piece);
    if (end >= clean.length) break;
    // Step back by `overlap`, then move forward to the next word start so chunks don't begin mid-word.
    let next = Math.max(end - overlap, start + 1);
    while (next < end && !/\s/.test(clean[next - 1]!)) next++;
    start = next;
  }
  return out;
}

/** Find the best boundary in the last 30% of the window: paragraph > sentence > space. */
function findBreak(text: string, start: number, end: number): number {
  const min = start + Math.floor((end - start) * 0.7);
  const window = text.slice(min, end);
  for (const pattern of [/\n\n(?![\s\S]*\n\n)/, /[.!?]\s(?![\s\S]*[.!?]\s)/, /\s(?![\s\S]*\s)/]) {
    const m = pattern.exec(window);
    if (m) return min + m.index + m[0].length;
  }
  return end;
}
