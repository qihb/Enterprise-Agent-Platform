import { DocumentError } from "../../modules/documents/errors";
import type { EmbeddingConfig } from "../../db/config";
import type { EmbeddingProvider } from "./types";

// OpenAI 兼容 /embeddings 接口；本地或外部服务皆可，凭据只读自服务端配置。
export const API_EMBEDDING_VERSION = "api-v1";

export type ApiEmbeddingOptions = Pick<EmbeddingConfig, "model" | "dimensions" | "baseUrl" | "apiKey"> & {
  version?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
};

export class ApiEmbedding implements EmbeddingProvider {
  readonly model: string;
  readonly version: string;
  readonly dimensions: number;
  private readonly options: ApiEmbeddingOptions;

  constructor(options: ApiEmbeddingOptions) {
    this.options = options;
    this.model = options.model;
    this.version = options.version ?? API_EMBEDDING_VERSION;
    this.dimensions = options.dimensions;
  }

  async embed(texts: string[]) {
    if (!texts.length) return [];
    const request = this.options.fetch ?? globalThis.fetch;
    const response = await request(`${this.options.baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: this.model, input: texts }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 30000),
    }).catch(() => { throw new DocumentError("embedding_failed"); });
    if (!response.ok) throw new DocumentError("embedding_failed");
    const payload = await response.json().catch(() => null) as { data?: { index?: number; embedding?: number[] }[] } | null;
    const data = [...(payload?.data ?? [])].sort((left, right) => (left.index ?? 0) - (right.index ?? 0));
    if (data.length !== texts.length
      || data.some((item) => !Array.isArray(item.embedding) || item.embedding.length !== this.dimensions)) {
      throw new DocumentError("embedding_failed");
    }
    return data.map((item) => item.embedding!);
  }
}
