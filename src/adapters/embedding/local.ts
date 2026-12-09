import { DocumentError } from "../../modules/documents/errors";
import type { EmbeddingConfig } from "../../db/config";
import type { EmbeddingProvider } from "./types";

// 本地预处理方案版本；更换切词/池化方式时递增，便于识别历史向量。
export const LOCAL_EMBEDDING_VERSION = "local-cls-normalized-v1";

export type FeaturePipeline = (
  texts: string[],
  options: { pooling: "cls"; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

export type LocalEmbeddingOptions = Pick<EmbeddingConfig, "model" | "dimensions" | "host" | "cacheDir"> & {
  version?: string;
  // 仅测试注入；缺省时惰性加载 @huggingface/transformers，避免 HTTP 进程加载推理引擎。
  load?: (options: LocalEmbeddingOptions) => Promise<FeaturePipeline>;
};

async function defaultLoad(options: LocalEmbeddingOptions): Promise<FeaturePipeline> {
  const transformers = await import("@huggingface/transformers");
  transformers.env.remoteHost = options.host;
  transformers.env.cacheDir = options.cacheDir;
  return await transformers.pipeline("feature-extraction", options.model) as unknown as FeaturePipeline;
}

export class LocalEmbedding implements EmbeddingProvider {
  readonly model: string;
  readonly version: string;
  readonly dimensions: number;
  private readonly options: LocalEmbeddingOptions;
  private pipeline?: Promise<FeaturePipeline>;

  constructor(options: LocalEmbeddingOptions) {
    this.options = options;
    this.model = options.model;
    this.version = options.version ?? LOCAL_EMBEDDING_VERSION;
    this.dimensions = options.dimensions;
  }

  private load() {
    this.pipeline ??= (this.options.load ?? defaultLoad)(this.options);
    return this.pipeline;
  }

  async embed(texts: string[]) {
    if (!texts.length) return [];
    let vectors: number[][];
    try {
      const pipeline = await this.load();
      vectors = (await pipeline(texts, { pooling: "cls", normalize: true })).tolist();
    } catch (error) {
      throw error instanceof DocumentError ? error : new DocumentError("embedding_failed");
    }
    // 维度与条数是落库前的硬约束，宁可显式失败也不写入错向量。
    if (!Array.isArray(vectors) || vectors.length !== texts.length
      || vectors.some((vector) => !Array.isArray(vector) || vector.length !== this.dimensions)) {
      throw new DocumentError("embedding_failed");
    }
    return vectors;
  }
}
