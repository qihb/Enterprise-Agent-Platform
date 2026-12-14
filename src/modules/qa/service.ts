import type { EmbeddingProvider } from "../../adapters/embedding/types";
import type { LlmProvider } from "../../adapters/llm/types";
import { clarifyCapability, listDocumentsCapability, qaAnswerCapability, queryDocumentsCapability } from "../agent/capabilities";
import { CapabilityRegistry } from "../agent/registry";
import { route } from "../agent/router";
import { QA_ANSWER } from "../agent/names";
import type { AgentContext, AgentResult, Turn } from "../agent/types";
import { DocumentError, UUID } from "../documents/errors";
import type { DocumentView } from "../documents/types";
import { answer } from "./answer";
import type { ChunkCrypto } from "./crypto";
import { retrieve, type RecallSink } from "./retrieval";

export const QUESTION_MAX_CHARS = 200;

// 检索与写入审计都是可替换的接缝，便于单测注入假实现。
export type QaSink = RecallSink & {
  canRead(documentId: string): Promise<boolean>;
  recordQuery(documentId: string | null, capability: string): Promise<unknown>;
};

export type AskInput = { question: string; documentId?: string; history?: readonly Turn[] };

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
      queryDocumentsCapability(listDocuments),
      qaAnswerCapability((context: AgentContext) => this.answerFromContent(context)),
      clarifyCapability(),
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

  // 「资料问答」能力：现有检索 + 归纳；把「有 / 无命中」映射成原因码。
  private async answerFromContent({ question, documentId, history }: AgentContext): Promise<AgentResult> {
    const embedding = await this.queryEmbedding(question);
    const chunks = await retrieve(this.sink, this.crypto, {
      query: question, embedding, documentId: documentId ?? undefined,
    });
    const result = await answer({ question, chunks, history }, this.llm);
    return { ...result, reason: result.found ? "found" : "no_match" };
  }

  async ask(input: AskInput): Promise<AgentResult> {
    const question = input.question.trim();
    if (!question || [...question].length > QUESTION_MAX_CHARS) throw new DocumentError("invalid_query");
    const documentId = input.documentId ?? null;
    if (documentId !== null && (!UUID.test(documentId) || !await this.sink.canRead(documentId))) {
      throw new DocumentError("not_found");
    }
    const history = input.history ?? [];
    // 单份资料内提问没有「列出资料」的语义，一律走资料问答；跨库提问才判意图。
    const decision = documentId === null
      ? await route(question, { llm: this.llm, capabilities: this.registry.list(), history })
      : { capability: QA_ANSWER, params: {} };
    const capability = this.registry.get(decision.capability);
    // rewrite 是结合历史改写后的独立问题，供检索与执行使用；缺省即原问题。
    const result = await capability.run({
      question: decision.rewrite ?? question, documentId, history, params: decision.params,
    });
    await this.sink.recordQuery(documentId, capability.name);
    return { ...result, source: capability.name };
  }
}
