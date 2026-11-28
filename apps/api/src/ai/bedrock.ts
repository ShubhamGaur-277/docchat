import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
  InvokeModelCommand,
} from "@aws-sdk/client-bedrock-runtime";
import type { AIProvider, ChatProvider, EmbeddingProvider, GenerateEvent, GenerateRequest } from "./types.js";

/** Titan Text Embeddings V2 takes one text per call, so we fan out with a small concurrency limit. */
class TitanEmbeddings implements EmbeddingProvider {
  constructor(
    private readonly client: BedrockRuntimeClient,
    private readonly modelId: string,
    readonly dimensions: number,
    private readonly concurrency = 4,
  ) {}

  async embed(texts: string[]): Promise<number[][]> {
    const results: number[][] = new Array(texts.length);
    let next = 0;
    const worker = async () => {
      while (next < texts.length) {
        const i = next++;
        results[i] = await this.embedOne(texts[i]!);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, texts.length) }, worker));
    return results;
  }

  private async embedOne(text: string): Promise<number[]> {
    const res = await this.client.send(
      new InvokeModelCommand({
        modelId: this.modelId,
        contentType: "application/json",
        accept: "application/json",
        body: JSON.stringify({ inputText: text, dimensions: this.dimensions, normalize: true }),
      }),
    );
    const payload = JSON.parse(new TextDecoder().decode(res.body)) as { embedding?: number[] };
    if (!payload.embedding) throw new Error("Bedrock embedding response had no 'embedding' field");
    return payload.embedding;
  }
}

/** Any Bedrock chat model that supports the Converse API (Claude, Nova, Llama, ...). */
class ConverseChat implements ChatProvider {
  constructor(
    private readonly client: BedrockRuntimeClient,
    readonly modelId: string,
  ) {}

  async *generateStream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<GenerateEvent> {
    const res = await this.client.send(
      new ConverseStreamCommand({
        modelId: this.modelId,
        system: [{ text: req.system }],
        messages: req.messages.map((m) => ({ role: m.role, content: [{ text: m.content }] })),
        inferenceConfig: {
          maxTokens: req.maxTokens ?? 1024,
          temperature: req.temperature ?? 0.2,
        },
      }),
      { abortSignal: signal },
    );

    if (!res.stream) return;
    for await (const event of res.stream) {
      const text = event.contentBlockDelta?.delta?.text;
      if (text) yield { type: "text", text };
      const usage = event.metadata?.usage;
      if (usage) {
        yield {
          type: "usage",
          usage: { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 },
        };
      }
    }
  }
}

export function createBedrockProvider(opts: {
  region: string;
  chatModelId: string;
  embedModelId: string;
  embedDimensions: number;
}): AIProvider {
  // Credentials come from the standard AWS chain (AWS_PROFILE, SSO, env vars, or an IAM role in AWS).
  const client = new BedrockRuntimeClient({ region: opts.region });
  return {
    embeddings: new TitanEmbeddings(client, opts.embedModelId, opts.embedDimensions),
    chat: new ConverseChat(client, opts.chatModelId),
  };
}
