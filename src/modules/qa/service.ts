import type { EmbeddingProvider } from "../../adapters/embedding/types";
import type { LlmProvider } from "../../adapters/llm/types";
import { ASK_SOURCE, orchestrate } from "../agent/orchestrator";
import type { BusinessQueryResult } from "../business/types";
import { filterHistoryByPermissions } from "./context-budget";
import { rewriteQuestion } from "./rewrite";
import { summarizeTurns } from "./summary";
import type { AgentResult, QueryStats, Turn } from "../agent/types";
import { DocumentError, UUID } from "../documents/errors";
import type { DocumentView } from "../documents/types";
import type { ParseStatus } from "../parsing/types";
import type { ChunkHit } from "../../db/qa-repository";
import type { ChunkCrypto } from "./crypto";
import { resolveDocument, type Tool } from "./tools";
import { retrieve, type RecallSink } from "./retrieval";

export const QUESTION_MAX_CHARS = 200;

// 检索、页级读取与写入审计都是可替换的接缝，便于单测注入假实现。
export type QaSink = RecallSink & {
  canRead(documentId: string): Promise<boolean>;
  blockHits(input: { documentId: string; blockIndex: number }): Promise<ChunkHit[]>;
  recordQuery(documentId: string | null, capability: string, metrics: QueryStats | null): Promise<unknown>;
  recordExternalBlocked?(documentId: string | null, reason: string): Promise<unknown>;
};

export type AskInput = {
  question: string;
  documentId?: string;
  // 该会话历史（服务端按会话解密后带回）。
  history?: readonly Turn[];
  // 该会话滚动摘要（较早对话的压缩），可选。
  summary?: string | null;
  // 客户端中止信号、流式增量回调与阶段状态回调（供接口层推 SSE）。
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onStatus?: (stage: "rewriting" | "retrieving" | "answering") => void;
};
export type QaServiceOptions = {
  externalEmbedding?: boolean;
  // 轻任务通道（追问改写 / 滚动摘要）：未配置时追问改写自动回退原问题。
  fastLlm?: LlmProvider | null;
  // 业务只读接入装配器：按当前员工可用操作返回模型可见的只读工具、结构化结果收集器，
  // 以及当前仍可用的服务编号集合（供历史二次过滤）。缺省表示该能力关闭。
  business?: () => Promise<QaBusinessContext>;
};

export type QaBusinessContext = {
  tools: readonly Tool[];
  results: () => readonly BusinessQueryResult[];
  usableServiceIds: readonly string[];
};

function isExternalApproved(document: DocumentView): boolean {
  return document.externalAllowed === true && document.classification !== "restricted";
}

// 解析失败 / 未提取到正文的资料没有任何正文可外发，不参与外发判定；
// 否则一份「废资料」会把同范围内其它资料的问答一并按在本地。
const NO_EXTERNAL_CONTENT = new Set<ParseStatus | null>(["failed", "no_text"]);

export class QaService {
  constructor(
    private readonly sink: QaSink,
    private readonly crypto: ChunkCrypto,
    private readonly embedder: EmbeddingProvider,
    private readonly llm: LlmProvider | null,
    private readonly listDocuments: () => Promise<DocumentView[]>,
    private readonly options: QaServiceOptions = {},
  ) {}

  // 查询嵌入失败不该阻断问答：降级为纯关键词路，仍能给出带出处的答案。
  private async queryEmbedding(question: string, allowExternal: boolean) {
    if (this.options.externalEmbedding && !allowExternal) return null;
    try {
      return (await this.embedder.embed([question]))[0] ?? null;
    } catch {
      return null;
    }
  }

  // 统一入口：校验 → 确认可见性 → 逐份外发判定 → 追问改写 → 取数归纳（可流式）→ 写审计。
  async ask(input: AskInput): Promise<AgentResult> {
    const question = input.question.trim();
    if (!question || [...question].length > QUESTION_MAX_CHARS) throw new DocumentError("invalid_query");
    const documentId = input.documentId ?? null;
    if (documentId !== null && (!UUID.test(documentId) || !await this.sink.canRead(documentId))) {
      throw new DocumentError("not_found");
    }

    // 逐份判定外发：一份不能外发不再拖累整次问答。
    // 解析失败 / 未提取到正文的资料本就没有正文可外发，不计入拦截；
    // 其余资料按「外发许可 + 密级」逐份放行——获准资料的正文照常交给模型归纳，
    // 未获准资料的正文一律留在本地，只把元数据（文件名 / 页数 / 解析状态）随清单外发并打标记。
    const visibleDocs = await this.listDocuments();
    const scopedDocs = documentId === null ? visibleDocs : visibleDocs.filter((doc) => doc.id === documentId);
    const restrictedDocumentIds = new Set(
      scopedDocs.filter((doc) => !NO_EXTERNAL_CONTENT.has(doc.parseStatus) && !isExternalApproved(doc)).map((doc) => doc.id),
    );
    // 范围内只要有至少一份获准资料（或范围内根本没有资料），即可启用模型与外部嵌入。
    const allowExternal = scopedDocs.length === 0 || restrictedDocumentIds.size < scopedDocs.length;
    const effectiveLlm = allowExternal ? this.llm : null;
    const effectiveFastLlm = allowExternal ? this.options.fastLlm ?? null : null;

    // 业务只读接入：按当前员工可用操作组装只读工具；装配失败不影响资料问答（业务路整体退化为无）。
    const business = this.options.business ? await this.options.business().catch(() => null) : null;
    const usableServiceIds = business ? new Set(business.usableServiceIds) : undefined;

    // 历史先按当前外发权限二次过滤：撤权或受限资料的旧对话正文不再外发；
    // 涉及已停用 / 已撤权业务服务的旧轮次同样不再外发。
    const history = filterHistoryByPermissions(input.history ?? [], restrictedDocumentIds, usableServiceIds);

    // 追问改写与话题门控：把含代词的追问改写为独立检索词；切换新话题时轻装上阵（省略历史）。
    input.onStatus?.("rewriting");
    const rewrite = await rewriteQuestion({
      question, history, llm: effectiveFastLlm, signal: input.signal,
    });
    const retrievalQuery = rewrite.query;
    const contextHistory: readonly Turn[] = rewrite.newTopic ? [] : history;

    const scope = documentId ?? undefined;
    const retrieveScoped = async (query: string, scoped?: string) => {
      const embedding = await this.queryEmbedding(query, allowExternal);
      return retrieve(this.sink, this.crypto, { query, embedding, documentId: scoped });
    };
    // 初始召回用改写后的独立查询，仍覆盖整个会话范围，再按资料拆分：可外发的进模型，未获批的只留本地。
    input.onStatus?.("retrieving");
    const recalled = await retrieveScoped(retrievalQuery, scope);
    const externalChunks = recalled.filter((chunk) => !restrictedDocumentIds.has(chunk.documentId));
    const localChunks = recalled.filter((chunk) => restrictedDocumentIds.has(chunk.documentId));

    input.onStatus?.("answering");
    const result = await orchestrate(
      {
        question, documentId, history: contextHistory, summary: input.summary ?? null,
        localChunks, restrictedDocumentIds, usableServiceIds, signal: input.signal, onDelta: input.onDelta,
      },
      {
        listDocuments: async () => visibleDocs,
        // 交给模型的片段仅限可外发的部分；本地片段由编排层单独透出，不进模型上下文。
        retrieve: async () => externalChunks,
        // 按需取数：可按文件名把范围收窄到某一份资料，未给出则沿用会话范围；结果只保留可外发片段。
        search: async ({ filename }) => {
          const target = filename ? resolveDocument(visibleDocs, filename) : null;
          if (filename && !target) return [];
          const chunks = await retrieveScoped(retrievalQuery, target?.id ?? scope);
          return chunks.filter((chunk) => !restrictedDocumentIds.has(chunk.documentId));
        },
        // 读某一块：未获准外发的资料一律拒绝按块取正文，避免其正文经工具通道外发。
        read: async ({ documentId: id, blockIndex }) => {
          if (restrictedDocumentIds.has(id)) return null;
          const hits = await this.sink.blockHits({ documentId: id, blockIndex });
          const texts = hits.flatMap((hit) => {
            try {
              return [this.crypto.decrypt(hit.textCipher, {
                documentId: hit.documentId, jobId: hit.jobId, blockIndex: hit.blockIndex, chunkIndex: hit.chunkIndex,
              })];
            } catch { return []; }
          });
          return texts.length ? texts.join("\n") : null;
        },
        llm: effectiveLlm,
        // 业务只读工具与结构化结果：能力未配置时为空，模型看不到任何业务操作。
        businessTools: business?.tools ?? [],
        businessResults: business?.results,
      },
    );
    const hasExternal = Boolean(this.llm) || Boolean(this.options.externalEmbedding);
    const keptLocal = localChunks.length > 0;
    // 确有未获准资料的正文被留在本地时记一次拦截审计；
    // 整次都没调用模型（范围内没有获准资料）时才在结果上标注，用于前端整段提示横幅。
    if (hasExternal && keptLocal) await this.sink.recordExternalBlocked?.(documentId, "unapproved_or_restricted_document");
    const externalBlocked = hasExternal && keptLocal && effectiveLlm === null;
    await this.sink.recordQuery(documentId, result.source ?? ASK_SOURCE, result.stats ?? null);
    return externalBlocked ? { ...result, externalBlocked: true } : result;
  }

  // 接口层触发的会话滚动摘要：轻任务模型与降级口径都由服务层持有，调用方给历史与上一条摘要。
  async rollingSummary(input: {
    history: readonly Turn[];
    previousSummary?: string | null;
    signal?: AbortSignal;
  }): Promise<string | null> {
    return summarizeTurns({
      history: input.history,
      previousSummary: input.previousSummary ?? null,
      llm: this.options.fastLlm ?? null,
      signal: input.signal,
    });
  }
}
