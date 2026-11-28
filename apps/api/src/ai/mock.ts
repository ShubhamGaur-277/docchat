import { createHash } from "node:crypto";
import type { AIProvider, ChatProvider, EmbeddingProvider, GenerateEvent, GenerateRequest } from "./types.js";

/**
 * Offline provider for local development and tests.
 * Embeddings are a hashed bag-of-words (so similar wording retrieves similar chunks),
 * and "answers" quote the most relevant retrieved sources. No network calls.
 */
const STOPWORDS = new Set(
  "a an and are as at be by for from has have how i in is it its of on or that the this to was what when where which who why will with you your".split(" "),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

class HashedEmbeddings implements EmbeddingProvider {
  constructor(readonly dimensions: number) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.embedOne(t));
  }

  private embedOne(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    for (const token of tokenize(text)) {
      const h = createHash("sha1").update(token).digest();
      const idx = h.readUInt32BE(0) % this.dimensions;
      v[idx]! += h[4]! & 1 ? 1 : -1;
    }
    const norm = Math.hypot(...v) || 1;
    return v.map((x) => x / norm);
  }
}

/** The sentence sharing the most words with the question (ties go to the earliest). */
function bestSentence(text: string, qTokens: Set<string>): string {
  const sentences = text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3);
  let best = sentences[0] ?? "";
  let bestScore = -1;
  for (const s of sentences) {
    const score = tokenize(s).filter((t) => qTokens.has(t)).length;
    if (score > bestScore) {
      best = s;
      bestScore = score;
    }
  }
  return best.slice(0, 280);
}

class ExtractiveChat implements ChatProvider {
  readonly modelId = "mock-extractive";

  async *generateStream(req: GenerateRequest): AsyncIterable<GenerateEvent> {
    const question = req.messages.at(-1)?.content ?? "";
    // The RAG prompt puts sources inside <source id="N"> tags; quote the first sentence of the top ones.
    const sources = [...req.system.matchAll(/<source id="(\d+)"[^>]*>\n?([\s\S]*?)<\/source>/g)];
    let answer: string;
    if (sources.length === 0) {
      answer = "I couldn't find anything about that in the uploaded documents.";
    } else {
      const qTokens = new Set(tokenize(question));
      const lines = sources.slice(0, 3).map(([, id, body]) => `- ${bestSentence(body ?? "", qTokens)} [${id}]`);
      answer = `(Mock mode, no LLM.) Most relevant passages for "${question.slice(0, 80)}":\n\n${lines.join("\n")}`;
    }
    for (const word of answer.split(/(?<=\s)/)) {
      yield { type: "text", text: word };
      await new Promise((r) => setTimeout(r, 8));
    }
    yield { type: "usage", usage: { inputTokens: 0, outputTokens: 0 } };
  }
}

export function createMockProvider(dimensions: number): AIProvider {
  return { embeddings: new HashedEmbeddings(dimensions), chat: new ExtractiveChat() };
}
