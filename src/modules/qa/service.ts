import type { EmbeddingProvider } from "../../adapters/embedding/types";
import type { LlmProvider } from "../../adapters/llm/types";
import { DocumentError, UUID } from "../documents/errors";
import { answer, type AnswerResult } from "./answer";
import type { ChunkCrypto } from "./crypto";
import { retrieve, type RecallSink } from "./retrieval";

export const QUESTION_MAX_CHARS = 200;

// 检索与写入审计都是可替换的接缝，便于单测注入假实现。
export type QaSink = RecallSink & {
  canRead(documentId: string): Promise<boolean>;
  recordQuery(documentId: string | null): Promise<unknown>;
};

export class QaService {
  constructor(
    private readonly sink: QaSink,
    private readonly crypto: ChunkCrypto,
    private readonly embedder: EmbeddingProvider,
    private readonly llm: LlmProvider | null,
  ) {}

  // 查询嵌入失败不该阻断问答：降级为纯关键词路，仍能给出带出处的答案。
  private async queryEmbedding(question: string) {
    try {
      return (await this.embedder.embed([question]))[0] ?? null;
    } catch {
      return null;
    }
  }

  async ask(input: { question: string; documentId?: string }): Promise<AnswerResult> {
    const question = input.question.trim();
    if (!question || [...question].length > QUESTION_MAX_CHARS) throw new DocumentError("invalid_query");
    const documentId = input.documentId ?? null;
    if (documentId !== null && (!UUID.test(documentId) || !await this.sink.canRead(documentId))) {
      throw new DocumentError("not_found");
    }
    const embedding = await this.queryEmbedding(question);
    const chunks = await retrieve(this.sink, this.crypto, {
      query: question, embedding, documentId: documentId ?? undefined,
    });
    const result = await answer({ question, chunks }, this.llm);
    await this.sink.recordQuery(documentId);
    return result;
  }
}
