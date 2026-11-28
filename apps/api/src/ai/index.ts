import type { Config } from "../config.js";
import { createBedrockProvider } from "./bedrock.js";
import { createMockProvider } from "./mock.js";
import type { AIProvider } from "./types.js";

export function createAIProvider(config: Config): AIProvider {
  if (config.AI_PROVIDER === "bedrock") {
    return createBedrockProvider({
      region: config.AWS_REGION,
      chatModelId: config.BEDROCK_CHAT_MODEL_ID,
      embedModelId: config.BEDROCK_EMBED_MODEL_ID,
      embedDimensions: config.EMBED_DIMENSIONS,
    });
  }
  return createMockProvider(config.EMBED_DIMENSIONS);
}

export type * from "./types.js";
