import { ApiEmbedding } from "../../adapters/embedding/api";
import { LocalEmbedding } from "../../adapters/embedding/local";
import type { EmbeddingProvider } from "../../adapters/embedding/types";
import type { EmbeddingConfig } from "../../db/config";

export function embeddingProvider(config: EmbeddingConfig): EmbeddingProvider {
  return config.provider === "api" ? new ApiEmbedding(config) : new LocalEmbedding(config);
}
