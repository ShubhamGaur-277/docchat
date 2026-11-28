import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { fileExtension, SUPPORTED_TYPES, UnsupportedFileError } from "./ingest/parse.js";
import { EmptyDocumentError, type RagService } from "./rag/service.js";
import type { VectorStore } from "./store/types.js";
import { DailyLimitExceededError, type UsageGuard } from "./usage/guard.js";

export interface ServerDeps {
  rag: RagService;
  store: VectorStore;
  guard?: UsageGuard;
  corsOrigin: string;
  maxUploadMb: number;
  /** Keep at most this many documents, removing the oldest. 0 = no limit. */
  maxDocuments?: number;
  info: { provider: string; chatModel: string; vectorStore: string };
  /** Directory of the built web app to serve (optional). */
  webDir?: string;
  logger?: boolean;
}

const chatBody = z.object({
  question: z.string().trim().min(1).max(4000),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20000) }))
    .max(40)
    .default([]),
});

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? true, bodyLimit: 1024 * 1024 });

  await app.register(cors, { origin: deps.corsOrigin.split(",").map((s) => s.trim()) });
  await app.register(multipart, { limits: { fileSize: deps.maxUploadMb * 1024 * 1024, files: 1 } });

  app.get("/api/health", async () => ({ ok: true, ...deps.info, usage: deps.guard?.snapshot() }));

  app.get("/api/documents", async () => ({ documents: await deps.store.listDocuments() }));

  app.post("/api/documents", async (req, reply) => {
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: "Attach a file in the 'file' field." });
    if (!(SUPPORTED_TYPES as readonly string[]).includes(fileExtension(file.filename))) {
      return reply.code(415).send({ error: `Unsupported file type. Use ${SUPPORTED_TYPES.join(", ")}.` });
    }
    let data: Buffer;
    try {
      data = await file.toBuffer();
    } catch {
      return reply.code(413).send({ error: `File is larger than ${deps.maxUploadMb} MB.` });
    }
    try {
      const document = await deps.rag.ingest(file.filename, data);
      if (deps.maxDocuments) await pruneOldest(deps.store, deps.maxDocuments);
      return reply.code(201).send({ document });
    } catch (err) {
      if (err instanceof UnsupportedFileError) return reply.code(415).send({ error: err.message });
      if (err instanceof EmptyDocumentError) return reply.code(422).send({ error: err.message });
      if (err instanceof DailyLimitExceededError) return reply.code(429).send({ error: err.message });
      req.log.error(err, "ingest failed");
      return reply.code(502).send({ error: describeUpstreamError(err) });
    }
  });

  app.delete<{ Params: { id: string } }>("/api/documents/:id", async (req, reply) => {
    const ok = await deps.store.deleteDocument(req.params.id);
    return ok ? reply.code(204).send() : reply.code(404).send({ error: "Document not found." });
  });

  /** Streams the answer as Server-Sent Events: sources -> token* -> done (or error). */
  app.post("/api/chat", async (req, reply) => {
    const parsed = chatBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid body" });

    // Stop generating (and stop paying for tokens) if the client disconnects mid-answer.
    // Note: req.raw "close" fires once the request body is read, so watch the *response* instead.
    const abort = new AbortController();
    reply.raw.on("close", () => {
      if (!reply.raw.writableFinished) abort.abort();
    });

    // hijack() bypasses Fastify's reply pipeline, so copy the CORS headers the cors plugin already set.
    const corsHeaders = Object.fromEntries(
      Object.entries(reply.getHeaders()).filter(([k]) => k.toLowerCase().startsWith("access-control-") || k.toLowerCase() === "vary"),
    );
    reply.hijack();
    reply.raw.writeHead(200, {
      ...corsHeaders,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event: string, data: unknown) => reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    try {
      for await (const ev of deps.rag.answer(parsed.data.question, parsed.data.history, abort.signal)) {
        if (abort.signal.aborted) break;
        if (ev.type === "sources") send("sources", ev.sources);
        else if (ev.type === "token") send("token", ev.text);
        else send("done", { citations: ev.citations, usage: ev.usage, model: ev.model });
      }
    } catch (err) {
      if (err instanceof DailyLimitExceededError) {
        send("error", { error: err.message });
      } else if (!abort.signal.aborted) {
        req.log.error(err, "chat failed");
        send("error", { error: describeUpstreamError(err) });
      }
    } finally {
      reply.raw.end();
    }
  });

  // Production: serve the built web app from the same origin, with SPA fallback for client routes.
  const webDir = deps.webDir ? resolve(deps.webDir) : null;
  if (webDir && existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/")) return reply.sendFile("index.html");
      return reply.code(404).send({ error: "Not found." });
    });
  }

  return app;
}

/** Turn AWS SDK errors into messages a user can act on, without leaking internals. */
export function describeUpstreamError(err: unknown): string {
  const name = (err as { name?: string })?.name ?? "";
  const message = (err as { message?: string })?.message ?? "";
  if (name === "AccessDeniedException")
    return "AWS denied access to the Bedrock model. Enable model access in the Bedrock console and check IAM permissions.";
  if (name === "ThrottlingException" || name === "ServiceQuotaExceededException")
    return "Bedrock rate limit or daily quota reached. Wait and retry, or request a quota increase.";
  if (name === "ResourceNotFoundException" || name === "ValidationException")
    return `Bedrock rejected the request (${name}). Check the model ID and region in your .env.`;
  if (name === "CredentialsProviderError" || /Could not load credentials/i.test(message))
    return "No AWS credentials found. Run `aws configure` or `aws sso login`, or set AWS_PROFILE.";
  return "Something went wrong talking to the AI service. Check the server logs.";
}

/** Removes the oldest documents until at most `max` remain. */
export async function pruneOldest(store: VectorStore, max: number): Promise<void> {
  const docs = await store.listDocuments();
  const excess = docs.length - max;
  if (excess <= 0) return;
  const oldest = [...docs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, excess);
  for (const d of oldest) await store.deleteDocument(d.id);
}
