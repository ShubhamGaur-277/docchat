import { describe, expect, it } from "vitest";
import { chunkPages, splitText } from "../src/ingest/chunk.js";

describe("splitText", () => {
  it("returns short text as a single chunk", () => {
    expect(splitText("Hello world.", 100, 10)).toEqual(["Hello world."]);
  });

  it("returns nothing for blank text", () => {
    expect(splitText("   \n ", 100, 10)).toEqual([]);
  });

  it("keeps every chunk within the size limit and covers all words", () => {
    const words = Array.from({ length: 400 }, (_, i) => `word${i}`);
    const text = words.join(" ");
    const chunks = splitText(text, 200, 40);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(200);
    const seen = new Set(chunks.flatMap((c) => c.split(" ")));
    for (const w of words) expect(seen.has(w)).toBe(true);
  });

  it("never starts a chunk in the middle of a word", () => {
    const text = Array.from({ length: 200 }, (_, i) => `token${i}`).join(" ");
    for (const c of splitText(text, 150, 30)) expect(c).toMatch(/^token\d+/);
  });

  it("prefers sentence boundaries", () => {
    const sentence = "This is a sentence that has a reasonable length for testing. ";
    const chunks = splitText(sentence.repeat(20), 300, 50);
    for (const c of chunks.slice(0, -1)) expect(c.endsWith(".")).toBe(true);
  });

  it("overlaps consecutive chunks", () => {
    const text = Array.from({ length: 300 }, (_, i) => `w${i}`).join(" ");
    const [a, b] = splitText(text, 200, 60);
    const lastWordOfA = a!.split(" ").at(-1)!;
    expect(b!.includes(lastWordOfA)).toBe(true);
  });
});

describe("chunkPages", () => {
  it("never merges text across pages and keeps page numbers", () => {
    const chunks = chunkPages(
      [
        { page: 1, text: "Alpha content." },
        { page: 2, text: "Beta content." },
      ],
      500,
      50,
    );
    expect(chunks).toEqual([
      { page: 1, index: 0, text: "Alpha content." },
      { page: 2, index: 1, text: "Beta content." },
    ]);
  });

  it("rejects overlap >= size", () => {
    expect(() => chunkPages([{ page: 1, text: "x" }], 100, 100)).toThrow();
  });
});
