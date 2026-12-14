import type { EmbeddingProvider } from "../../adapters/embedding/types";
import type { LlmProvider } from "../../adapters/llm/types";
import { listDocumentsCapability, qaAnswerCapability } from "../agent/capabilities";
import { CapabilityRegistry } from "../agent/registry";
import { QA_ANSWER, route } from "../agent/router";
import type { AgentContext } from "../agent/types";
import { DocumentError, UUID } from "../documents/errors";
import type { DocumentView } from "../documents/types";
import { answer, type AnswerResult } from "./answer";
import type { ChunkCrypto } from "./crypto";
import { retrieve, type RecallSink } from "./retrieval";

export const QUESTION_MAX_CHARS = 200;

// 检索与写入审计都是可替换的接缝，便于单测注入假实现。
export type QaSink = RecallSink & {
  canRead(documentId: string): Promise<boolean>;
  recordQuery(documentId: string | null, capability: string): Promise<unknown>;
};

export class QaService {
  private readonly registry: CapabilityRegistry;

  constructor(
    private readonly sink: QaSink,
    private readonly crypto: ChunkCrypto,
    private readonly embedder: EmbeddingProvider,
    private readonly llm: LlmProvider | null,
    listDocuments: () => Promise<DocumentView[]>,
  ) {
    this.registry = new CapabilityRegistry([
      listDocumentsCapability(listDocuments),
      qaAnswerCapability((context: AgentContext) => this.answerFromContent(context)),
    ]);
  }

  // 查询嵌入失败不该阻断问答：降级为纯关键词路，仍能给出带出处的答案。
  private async queryEmbedding(question: string) {
    try {
      return (await this.embedder.embed([question]))[0] ?? null;
    } catch {
      return null;
    }
  }

  // 「资料问答」能力：现有检索 + 归纳，行为不变。
  private async answerFromContent({ question, documentId }: AgentContext): Promise<AnswerResult> {
    const embedding = await this.queryEmbedding(question);
    const chunks = await retrieve(this.sink, this.crypto, {
      query: question, embedding, documentId: documentId ?? undefined,
    });
    return answer({ question, chunks }, this.llm);
  }

  async ask(input: { question: string; documentId?: string }): Promise<AnswerResult> {
    const question = input.question.trim();
    if (!question || [...question].length > QUESTION_MAX_CHARS) throw new DocumentError("invalid_query");
    const documentId = input.documentId ?? null;
    if (documentId !== null && (!UUID.test(documentId) || !await this.sink.canRead(documentId))) {
      throw new DocumentError("not_found");
    }
    // 单份资料内提问没有「列出资料」的语义，一律走资料问答；跨库提问才按规则路由。
    const capability = this.registry.get(documentId === null ? route(question) : QA_ANSWER);
    const result = await capability.run({ question, documentId });
    await this.sink.recordQuery(documentId, capability.name);
    return result;
  }
}
