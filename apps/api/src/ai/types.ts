export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateRequest {
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/** Streamed events from a chat model. */
export type GenerateEvent =
  | { type: "text"; text: string }
  | { type: "usage"; usage: Usage };

export interface EmbeddingProvider {
  readonly dimensions: number;
  /** Returns one L2-normalised vector per input text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

export interface ChatProvider {
  readonly modelId: string;
  generateStream(req: GenerateRequest, signal?: AbortSignal): AsyncIterable<GenerateEvent>;
}

export interface AIProvider {
  embeddings: EmbeddingProvider;
  chat: ChatProvider;
}
