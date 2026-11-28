import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createMockProvider } from "../src/ai/mock.js";
import { RagService } from "../src/rag/service.js";
import { buildServer, describeUpstreamError } from "../src/server.js";
import { MemoryVectorStore } from "../src/store/memory.js";

let app: FastifyInstance;

async function makeApp() {
  const store = new MemoryVectorStore();
  const rag = new RagService(createMockProvider(256), store, { topK: 3, chunkSize: 300, chunkOverlap: 50 });
  app = await buildServer({
    rag,
    store,
    corsOrigin: "http://localhost:5173",
    maxUploadMb: 1,
    info: { provider: "mock", chatModel: "mock-extractive", vectorStore: "memory" },
    logger: false,
  });
  return app;
}

function multipart(filename: string, content: string) {
  const boundary = "----testboundary";
  const body =
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
    `Content-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  return { payload: body, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

afterEach(async () => {
  await app?.close();
});

describe("HTTP API", () => {
  it("reports health", async () => {
    await makeApp();
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, provider: "mock" });
  });

  it("uploads, lists and deletes a document", async () => {
    await makeApp();
    const up = await app.inject({
      method: "POST",
      url: "/api/documents",
      ...multipart("notes.txt", "Our office is open Monday to Friday from 9am to 6pm."),
    });
    expect(up.statusCode).toBe(201);
    const id = up.json().document.id as string;

    const list = await app.inject({ method: "GET", url: "/api/documents" });
    expect(list.json().documents).toHaveLength(1);

    expect((await app.inject({ method: "DELETE", url: `/api/documents/${id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "DELETE", url: `/api/documents/${id}` })).statusCode).toBe(404);
  });

  it("rejects unsupported uploads", async () => {
    await makeApp();
    const res = await app.inject({ method: "POST", url: "/api/documents", ...multipart("virus.exe", "MZ") });
    expect(res.statusCode).toBe(415);
  });

  it("streams a chat answer as server-sent events", async () => {
    await makeApp();
    await app.inject({
      method: "POST",
      url: "/api/documents",
      ...multipart("hours.txt", "Our office is open Monday to Friday from 9am to 6pm."),
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/chat",
      headers: { origin: "http://localhost:5173" },
      payload: { question: "When is the office open?" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    const events = [...res.body.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
    expect(events[0]).toBe("sources");
    expect(events).toContain("token");
    expect(events.at(-1)).toBe("done");
  });

  it("streams a full answer over a real HTTP connection", async () => {
    // inject() doesn't emulate socket close events, so exercise a real listener too.
    await makeApp();
    await app.inject({
      method: "POST",
      url: "/api/documents",
      ...multipart("hours.txt", "Our office is open Monday to Friday from 9am to 6pm."),
    });
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const res = await fetch(`${address}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "When is the office open?" }),
    });
    const body = await res.text();
    const events = [...body.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]);
    expect(events[0]).toBe("sources");
    expect(events.filter((e) => e === "token").length).toBeGreaterThan(3);
    expect(events.at(-1)).toBe("done");
  });

  it("validates the chat body", async () => {
    await makeApp();
    const res = await app.inject({ method: "POST", url: "/api/chat", payload: { question: "" } });
    expect(res.statusCode).toBe(400);
  });
});

describe("describeUpstreamError", () => {
  it("maps common Bedrock errors to actionable messages", () => {
    expect(describeUpstreamError({ name: "ThrottlingException" })).toMatch(/quota/);
    expect(describeUpstreamError({ name: "AccessDeniedException" })).toMatch(/model access/);
    expect(describeUpstreamError(new Error("boom"))).toMatch(/server logs/);
  });
});
