import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ChunkRecord, DocumentRecord, SearchHit, VectorStore } from "./types.js";

interface Snapshot {
  documents: DocumentRecord[];
  chunks: ChunkRecord[];
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) throw new Error(`Vector length mismatch: ${a.length} vs ${b.length}`);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na === 0 || nb === 0 ? 0 : dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * Brute-force vector store kept in memory and saved to a JSON file.
 * Fine for a few thousand chunks; use the pgvector store beyond that.
 */
export class MemoryVectorStore implements VectorStore {
  private documents = new Map<string, DocumentRecord>();
  private chunks: ChunkRecord[] = [];
  private writing: Promise<void> = Promise.resolve();

  /** @param filePath where to persist; omit for a purely in-memory store (tests). */
  constructor(private readonly filePath?: string) {}

  async init(): Promise<void> {
    if (!this.filePath) return;
    try {
      const snap = JSON.parse(await readFile(this.filePath, "utf8")) as Snapshot;
      this.documents = new Map(snap.documents.map((d) => [d.id, d]));
      this.chunks = snap.chunks;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }

  async addDocument(doc: DocumentRecord, chunks: ChunkRecord[]): Promise<void> {
    this.documents.set(doc.id, doc);
    this.chunks.push(...chunks);
    await this.persist();
  }

  async listDocuments(): Promise<DocumentRecord[]> {
    return [...this.documents.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async deleteDocument(id: string): Promise<boolean> {
    if (!this.documents.delete(id)) return false;
    this.chunks = this.chunks.filter((c) => c.documentId !== id);
    await this.persist();
    return true;
  }

  async search(embedding: number[], topK: number): Promise<SearchHit[]> {
    return this.chunks
      .map((c) => ({ c, score: cosineSimilarity(embedding, c.embedding) }))
      .sort((x, y) => y.score - x.score)
      .slice(0, topK)
      .map(({ c, score }) => ({
        chunkId: c.id,
        documentId: c.documentId,
        filename: this.documents.get(c.documentId)?.filename ?? "unknown",
        page: c.page,
        text: c.text,
        score,
      }));
  }

  async close(): Promise<void> {
    await this.writing;
  }

  /** Serialise writes and write atomically (temp file + rename) so a crash can't corrupt the store. */
  private persist(): Promise<void> {
    const filePath = this.filePath;
    if (!filePath) return Promise.resolve();
    const snapshot: Snapshot = { documents: [...this.documents.values()], chunks: this.chunks };
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      await writeFile(tmp, JSON.stringify(snapshot));
      await rename(tmp, filePath);
    });
    return this.writing;
  }
}
