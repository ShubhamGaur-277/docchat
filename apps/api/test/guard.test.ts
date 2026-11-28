import { describe, expect, it } from "vitest";
import type { AIProvider } from "../src/ai/types.js";
import { createMockProvider } from "../src/ai/mock.js";
import { RagService } from "../src/rag/service.js";
import { MemoryVectorStore } from "../src/store/memory.js";
import { DailyLimitExceededError, estimateTokens, UsageGuard } from "../src/usage/guard.js";

describe("UsageGuard", () => {
  it("allows spending up to the limit and blocks beyond it", async () => {
    const g = new UsageGuard(100);
    g.assertCanSpend(100);
    await g.record(90);
    expect(() => g.assertCanSpend(10)).not.toThrow();
    expect(() => g.assertCanSpend(11)).toThrow(DailyLimitExceededError);
  });

  it("resets at the start of a new UTC day", async () => {
    let now = new Date("2026-11-28T23:59:00Z");
    const g = new UsageGuard(50, undefined, () => now);
    await g.record(50);
    expect(() => g.assertCanSpend(1)).toThrow();
    now = new Date("2026-11-29T00:00:01Z");
    expect(() => g.assertCanSpend(1)).not.toThrow();
    expect(g.snapshot()).toEqual({ day: "2026-11-29", tokens: 0, limit: 50 });
  });

  it("is disabled when the limit is 0", async () => {
    const g = new UsageGuard(0);
    await g.record(1_000_000);
    expect(() => g.assertCanSpend(1_000_000)).not.toThrow();
  });

  it("estimates about 4 characters per token", () => {
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });
});

describe("RagService with a usage guard", () => {
  /** Mock provider that reports a fixed token usage per answer, like Bedrock does. */
  function providerWithUsage(tokensPerAnswer: number): AIProvider {
    const base = createMockProvider(128);
    return {
      embeddings: base.embeddings,
      chat: {
        modelId: "fake",
        async *generateStream() {
          yield { type: "text", text: "Answer [1]" };
          yield { type: "usage", usage: { inputTokens: tokensPerAnswer, outputTokens: 0 } };
        },
      },
    };
  }

  it("refuses new questions once the daily budget is used up", async () => {
    const guard = new UsageGuard(1_000);
    const rag = new RagService(providerWithUsage(600), new MemoryVectorStore(), { topK: 2, chunkSize: 200, chunkOverlap: 20 }, guard);
    await rag.ingest("a.txt", Buffer.from("Some content about refunds and shipping."));

    for await (const _ of rag.answer("first question")) void _;
    expect(guard.snapshot().tokens).toBeGreaterThan(600);

    for await (const _ of rag.answer("second question")) void _; // still under 1000 before it starts
    await expect(async () => {
      for await (const _ of rag.answer("third question")) void _;
    }).rejects.toThrow(DailyLimitExceededError);
  });

  it("refuses ingestion that would exceed the budget", async () => {
    const guard = new UsageGuard(10);
    const rag = new RagService(createMockProvider(128), new MemoryVectorStore(), { topK: 2, chunkSize: 500, chunkOverlap: 20 }, guard);
    await expect(rag.ingest("big.txt", Buffer.from("x ".repeat(200)))).rejects.toThrow(DailyLimitExceededError);
  });
});
