import pg from "pg";
import pgvector from "pgvector/pg";
import type { ChunkRecord, DocumentRecord, SearchHit, VectorStore } from "./types.js";

/** PostgreSQL + pgvector store with an HNSW index for cosine distance. */
export class PgVectorStore implements VectorStore {
  private readonly pool: pg.Pool;

  constructor(
    connectionString: string,
    private readonly dimensions: number,
  ) {
    // Vectors are sent as text literals via toSql() and never read back,
    // so no custom type parser registration is needed.
    this.pool = new pg.Pool({ connectionString, max: 5 });
  }

  async init(): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("CREATE EXTENSION IF NOT EXISTS vector");
      await client.query(`
        CREATE TABLE IF NOT EXISTS documents (
          id          uuid PRIMARY KEY,
          filename    text NOT NULL,
          pages       int  NOT NULL,
          chunks      int  NOT NULL,
          size_bytes  bigint NOT NULL,
          created_at  timestamptz NOT NULL DEFAULT now()
        )`);
      await client.query(`
        CREATE TABLE IF NOT EXISTS chunks (
          id           uuid PRIMARY KEY,
          document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
          page         int  NOT NULL,
          idx          int  NOT NULL,
          text         text NOT NULL,
          embedding    vector(${this.dimensions}) NOT NULL
        )`);
      await client.query(
        "CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw ON chunks USING hnsw (embedding vector_cosine_ops)",
      );
    } finally {
      client.release();
    }
  }

  async addDocument(doc: DocumentRecord, chunks: ChunkRecord[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO documents (id, filename, pages, chunks, size_bytes, created_at) VALUES ($1,$2,$3,$4,$5,$6)",
        [doc.id, doc.filename, doc.pages, doc.chunks, doc.sizeBytes, doc.createdAt],
      );
      for (const c of chunks) {
        await client.query(
          "INSERT INTO chunks (id, document_id, page, idx, text, embedding) VALUES ($1,$2,$3,$4,$5,$6)",
          [c.id, c.documentId, c.page, c.index, c.text, pgvector.toSql(c.embedding)],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async listDocuments(): Promise<DocumentRecord[]> {
    const { rows } = await this.pool.query(
      "SELECT id, filename, pages, chunks, size_bytes, created_at FROM documents ORDER BY created_at DESC",
    );
    return rows.map((r) => ({
      id: r.id,
      filename: r.filename,
      pages: r.pages,
      chunks: r.chunks,
      sizeBytes: Number(r.size_bytes),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async deleteDocument(id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query("DELETE FROM documents WHERE id = $1", [id]);
    return (rowCount ?? 0) > 0;
  }

  async search(embedding: number[], topK: number): Promise<SearchHit[]> {
    const { rows } = await this.pool.query(
      `SELECT c.id, c.document_id, d.filename, c.page, c.text,
              1 - (c.embedding <=> $1) AS score
         FROM chunks c JOIN documents d ON d.id = c.document_id
        ORDER BY c.embedding <=> $1
        LIMIT $2`,
      [pgvector.toSql(embedding), topK],
    );
    return rows.map((r) => ({
      chunkId: r.id,
      documentId: r.document_id,
      filename: r.filename,
      page: r.page,
      text: r.text,
      score: Number(r.score),
    }));
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
