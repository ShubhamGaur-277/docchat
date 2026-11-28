import { extractText, getDocumentProxy } from "unpdf";

export interface ParsedPage {
  /** 1-based page number; plain-text files are a single "page" 1. */
  page: number;
  text: string;
}

export const SUPPORTED_TYPES = [".pdf", ".txt", ".md"] as const;

export function fileExtension(filename: string): string {
  const i = filename.lastIndexOf(".");
  return i === -1 ? "" : filename.slice(i).toLowerCase();
}

export async function parseDocument(filename: string, data: Buffer): Promise<ParsedPage[]> {
  const ext = fileExtension(filename);
  if (ext === ".pdf") {
    const pdf = await getDocumentProxy(new Uint8Array(data));
    const { text } = await extractText(pdf, { mergePages: false });
    return text.map((t, i) => ({ page: i + 1, text: normalise(t) })).filter((p) => p.text.length > 0);
  }
  if (ext === ".txt" || ext === ".md") {
    const text = normalise(data.toString("utf8"));
    return text ? [{ page: 1, text }] : [];
  }
  throw new UnsupportedFileError(filename);
}

export class UnsupportedFileError extends Error {
  constructor(filename: string) {
    super(`Unsupported file type for "${filename}". Supported: ${SUPPORTED_TYPES.join(", ")}`);
  }
}

function normalise(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
