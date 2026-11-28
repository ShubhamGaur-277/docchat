import { randomUUID } from "node:crypto";
import type { AIProvider, ChatMessage, Usage } from "../ai/types.js";
import { chunkPages } from "../ingest/chunk.js";
import { parseDocument } from "../ingest/parse.js";
import type { DocumentRecord, SearchHit, VectorStore } from "../store/types.js";
import { estimateTokens, type UsageGuard } from "../usage/guard.js";
import { buildSystemPrompt, extractCitations } from "./prompt.js";

export interface RagOptions {
  topK: number;
  chunkSize: number;
  chunkOverlap: number;
  /** Hits below this cosine similarity are dropped as irrelevant. */
  minScore?: number;
  /** How many earlier chat turns to send to the model for follow-up questions. */
  historyTurns?: number;
}

export interface Source {
  id: number;
  filename: string;
  page: number;
  text: string;
  score: number;
}

export type AnswerEvent =
  | { type: "sources"; sources: Source[] }
  | { type: "token"; text: string }
  | { type: "done"; citations: number[]; usage?: Usage; model: string };

/**
 * Bedrock's Converse API needs messages that start with "user" and alternate roles.
 * Drops empty messages, merges consecutive same-role messages and trims a leading assistant turn.
 */
export function normaliseHistory(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    const content = m.content.trim();
    if (!content) continue;
    const last = out.at(-1);
    if (last && last.role === m.role) last.content += `\n\n${content}`;
    else out.push({ role: m.role, content });
  }
  while (out[0]?.role === "assistant") out.shift();
  return out;
}

export class EmptyDocumentError extends Error {
  constructor(filename: string) {
    super(`No extractable text found in "${filename}". Scanned PDFs need OCR first.`);
  }
}

export class RagService {
  constructor(
    private readonly ai: AIProvider,
    private readonly store: VectorStore,
    private readonly opts: RagOptions,
    private readonly guard?: UsageGuard,
  ) {}

  async ingest(filename: string, data: Buffer): Promise<DocumentRecord> {
    const pages = await parseDocument(filename, data);
    const chunks = chunkPages(pages, this.opts.chunkSize, this.opts.chunkOverlap);
    if (chunks.length === 0) throw new EmptyDocumentError(filename);

    const embedTokens = chunks.reduce((n, c) => n + estimateTokens(c.text), 0);
    this.guard?.assertCanSpend(embedTokens);
    const embeddings = await this.ai.embeddings.embed(chunks.map((c) => c.text));
    await this.guard?.record(embedTokens);
    const doc: DocumentRecord = {
      id: randomUUID(),
      filename,
      pages: pages.length,
      chunks: chunks.length,
      sizeBytes: data.length,
      createdAt: new Date().toISOString(),
    };
    await this.store.addDocument(
      doc,
      chunks.map((c, i) => ({
        id: randomUUID(),
        documentId: doc.id,
        page: c.page,
        index: c.index,
        text: c.text,
        embedding: embeddings[i]!,
      })),
    );
    return doc;
  }

  async retrieve(query: string): Promise<SearchHit[]> {
    const [embedding] = await this.ai.embeddings.embed([query]);
    const hits = await this.store.search(embedding!, this.opts.topK);
    const min = this.opts.minScore ?? 0;
    return hits.filter((h) => h.score >= min);
  }

  /**
   * Answers the latest user question with retrieval-augmented generation.
   * Emits the sources first (so the UI can show them immediately), then streamed tokens, then citations.
   */
  async *answer(question: string, history: ChatMessage[] = [], signal?: AbortSignal): AsyncIterable<AnswerEvent> {
    // Refuse up front once today's token budget is spent; the real cost is recorded after generation.
    this.guard?.assertCanSpend(estimateTokens(question));
    const hits = await this.retrieve(question);
    const sources: Source[] = hits.map((h, i) => ({
      id: i + 1,
      filename: h.filename,
      page: h.page,
      text: h.text,
      score: Number(h.score.toFixed(4)),
    }));
    yield { type: "sources", sources };

    const turns = (this.opts.historyTurns ?? 6) * 2;
    const messages = normaliseHistory([...history.slice(-turns), { role: "user", content: question }]);

    let full = "";
    let usage: Usage | undefined;
    try {
      for await (const ev of this.ai.chat.generateStream({ system: buildSystemPrompt(hits), messages }, signal)) {
        if (ev.type === "text") {
          full += ev.text;
          yield { type: "token", text: ev.text };
        } else {
          usage = ev.usage;
        }
      }
    } finally {
      // Record spend even if the client disconnected mid-answer. If the model didn't report usage
      // (e.g. the stream was aborted), fall back to an estimate so the guard stays conservative.
      const chatTokens = usage
        ? usage.inputTokens + usage.outputTokens
        : estimateTokens(buildSystemPrompt(hits)) + estimateTokens(full);
      await this.guard?.record(estimateTokens(question) + chatTokens);
    }
    yield { type: "done", citations: extractCitations(full, sources.length), usage, model: this.ai.chat.modelId };
  }
}
