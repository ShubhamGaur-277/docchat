import { createAIProvider } from "./ai/index.js";
import { loadConfig } from "./config.js";
import { RagService } from "./rag/service.js";
import { buildServer } from "./server.js";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createVectorStore } from "./store/index.js";
import { UsageGuard } from "./usage/guard.js";

const config = loadConfig();
const ai = createAIProvider(config);
const store = createVectorStore(config);
await store.init();
const guard = new UsageGuard(config.DAILY_TOKEN_LIMIT, join(config.DATA_DIR, `usage.${config.AI_PROVIDER}.json`));
await guard.init();

const rag = new RagService(ai, store, {
  topK: config.TOP_K,
  chunkSize: config.CHUNK_SIZE,
  chunkOverlap: config.CHUNK_OVERLAP,
  // Real embeddings are well calibrated; drop clearly unrelated chunks. Mock embeddings are noisier.
  minScore: config.AI_PROVIDER === "bedrock" ? 0.2 : 0.05,
}, guard);

// Public demos: load sample documents so first-time visitors can ask questions straight away.
if (config.SEED_DIR && (await store.listDocuments()).length === 0) {
  for (const name of (await readdir(config.SEED_DIR)).sort()) {
    await rag.ingest(name, await readFile(join(config.SEED_DIR, name)));
  }
}

const app = await buildServer({
  rag,
  store,
  guard,
  corsOrigin: config.CORS_ORIGIN,
  webDir: config.WEB_DIST_DIR,
  maxUploadMb: config.MAX_UPLOAD_MB,
  maxDocuments: config.MAX_DOCUMENTS,
  info: { provider: config.AI_PROVIDER, chatModel: ai.chat.modelId, vectorStore: config.VECTOR_STORE },
});

const shutdown = async () => {
  await app.close();
  await store.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port: config.PORT, host: config.HOST });
app.log.info(`AI provider: ${config.AI_PROVIDER} (${ai.chat.modelId}), vector store: ${config.VECTOR_STORE}`);
