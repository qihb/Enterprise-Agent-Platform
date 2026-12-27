import type { EmbeddingProvider } from "../../adapters/embedding/types";
import type { ChunkBatch, PgQa } from "../../db/qa-repository";
import { chunkBlocks, type BlockText } from "./chunking";
import type { ChunkCrypto } from "./crypto";

// 单次送入模型的文本数；大文档分小批，避免一次性占满内存。
export const EMBEDDING_BATCH = 32;

export type ChunkSink = { replaceChunks: PgQa["replaceChunks"] };

// 解析成功后为整篇资料建立可检索分块。嵌入失败降级为纯关键词，正文分块仍落库。
export async function indexDocument(
  sink: ChunkSink, crypto: ChunkCrypto, embedder: EmbeddingProvider,
  input: { documentId: string; jobId: string; blocks: BlockText[] },
) {
  const chunks = chunkBlocks(input.blocks);
  const embeddings: (number[] | null)[] = chunks.map(() => null);
  let model: string | null = null;
  let version: string | null = null;
  if (chunks.length) {
    try {
      for (let start = 0; start < chunks.length; start += EMBEDDING_BATCH) {
        const vectors = await embedder.embed(chunks.slice(start, start + EMBEDDING_BATCH).map((chunk) => chunk.text));
        vectors.forEach((vector, offset) => { embeddings[start + offset] = vector; });
      }
      model = embedder.model;
      version = embedder.version;
    } catch {
      embeddings.fill(null);
      model = null;
      version = null;
      console.error("语义指纹生成失败，分块已按纯关键词索引。");
    }
  }
  const batch: ChunkBatch = {
    documentId: input.documentId, jobId: input.jobId,
    chunks: chunks.map((chunk, index) => ({ ...chunk, embedding: embeddings[index] ?? null })),
    embeddingModel: model, embeddingVersion: version,
  };
  return sink.replaceChunks(batch, crypto);
}
