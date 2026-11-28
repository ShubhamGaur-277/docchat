import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createMockProvider } from "../src/ai/mock.js";
import { RagService } from "../src/rag/service.js";
import { buildServer } from "../src/server.js";
import { MemoryVectorStore } from "../src/store/memory.js";

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function makeApp(opts: { maxDocuments?: number; webDir?: string } = {}) {
  const store = new MemoryVectorStore();
  const rag = new RagService(createMockProvider(128), store, { topK: 3, chunkSize: 300, chunkOverlap: 50 });
  app = await buildServer({
    rag,
    store,
    corsOrigin: "http://localhost:5173",
    maxUploadMb: 1,
    info: { provider: "mock", chatModel: "mock", vectorStore: "memory" },
    logger: false,
    ...opts,
  });
  return { app, store };
}

function upload(filename: string) {
  const b = "----b";
  return {
    method: "POST" as const,
    url: "/api/documents",
    payload: `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\nSome text in ${filename}.\r\n--${b}--\r\n`,
    headers: { "content-type": `multipart/form-data; boundary=${b}` },
  };
}

describe("public demo safeguards", () => {
  it("keeps only the newest documents when a limit is set", async () => {
    const { app, store } = await makeApp({ maxDocuments: 2 });
    for (const name of ["a.txt", "b.txt", "c.txt"]) {
      expect((await app.inject(upload(name))).statusCode).toBe(201);
      await new Promise((r) => setTimeout(r, 5)); // distinct createdAt
    }
    const names = (await store.listDocuments()).map((d) => d.filename).sort();
    expect(names).toEqual(["b.txt", "c.txt"]);
  });

  it("serves the built web app with a fallback for client routes, but not for unknown API paths", async () => {
    const webDir = await mkdtemp(join(tmpdir(), "docchat-web-"));
    await writeFile(join(webDir, "index.html"), "<!doctype html><title>DocChat</title>");
    const { app } = await makeApp({ webDir });
    const page = await app.inject({ method: "GET", url: "/some/route" });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("<title>DocChat</title>");
    expect((await app.inject({ method: "GET", url: "/api/nope" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
  });
});
