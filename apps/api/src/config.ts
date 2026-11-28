import { z } from "zod";

const schema = z.object({
  AI_PROVIDER: z.enum(["mock", "bedrock"]).default("mock"),
  AWS_REGION: z.string().default("us-east-1"),
  BEDROCK_CHAT_MODEL_ID: z.string().default("us.amazon.nova-lite-v1:0"),
  BEDROCK_EMBED_MODEL_ID: z.string().default("amazon.titan-embed-text-v2:0"),
  EMBED_DIMENSIONS: z.coerce.number().int().refine((n) => [256, 512, 1024].includes(n), {
    message: "Titan Text Embeddings V2 supports 256, 512 or 1024 dimensions",
  }).default(1024),

  VECTOR_STORE: z.enum(["memory", "pgvector"]).default("memory"),
  DATABASE_URL: z.string().default("postgres://rag:rag@localhost:5432/rag"),
  DATA_DIR: z.string().default("data"),

  PORT: z.coerce.number().int().default(3001),
  /** 127.0.0.1 for local dev; set 0.0.0.0 inside a container. */
  HOST: z.string().default("127.0.0.1"),
  /** Built web app to serve from the API (production single-service deploys). */
  WEB_DIST_DIR: z.string().optional(),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(15),
  /** Public demos: keep at most this many documents (oldest removed first). 0 = no limit. */
  MAX_DOCUMENTS: z.coerce.number().int().min(0).default(0),
  /** Folder of sample documents to load when the knowledge base starts empty. */
  SEED_DIR: z.string().optional(),
  TOP_K: z.coerce.number().int().min(1).max(20).default(5),
  /** Max model tokens per UTC day (embeddings + chat). 0 disables. 300k ≈ a few US cents on Nova Lite. */
  DAILY_TOKEN_LIMIT: z.coerce.number().int().min(0).default(300_000),
  CHUNK_SIZE: z.coerce.number().int().min(200).default(1000),
  CHUNK_OVERLAP: z.coerce.number().int().min(0).default(150),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  if (parsed.data.CHUNK_OVERLAP >= parsed.data.CHUNK_SIZE) {
    throw new Error("CHUNK_OVERLAP must be smaller than CHUNK_SIZE");
  }
  return parsed.data;
}
