import { join } from "node:path";
import type { Config } from "../config.js";
import { MemoryVectorStore } from "./memory.js";
import { PgVectorStore } from "./pgvector.js";
import type { VectorStore } from "./types.js";

export function createVectorStore(config: Config): VectorStore {
  if (config.VECTOR_STORE === "pgvector") {
    return new PgVectorStore(config.DATABASE_URL, config.EMBED_DIMENSIONS);
  }
  // Separate files per provider so mock and real embeddings never get mixed.
  return new MemoryVectorStore(join(config.DATA_DIR, `store.${config.AI_PROVIDER}.json`));
}

export type * from "./types.js";
