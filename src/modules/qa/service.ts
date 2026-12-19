import type { EmbeddingProvider } from "../../adapters/embedding/types";
import type { LlmProvider } from "../../adapters/llm/types";
import { ASK_SOURCE, orchestrate } from "../agent/orchestrator";
import type { AgentResult, QueryStats, Turn } from "../agent/types";
import { DocumentError, UUID } from "../documents/errors";
import type { DocumentView } from "../documents/types";
import type { ParseStatus } from "../parsing/types";
import type { ChunkHit } from "../../db/qa-repository";
import type { ChunkCrypto } from "./crypto";
import { resolveDocument } from "./tools";
import { retrieve, type RecallSink } from "./retrieval";

export const QUESTION_MAX_CHARS = 200;

// 检索、页级读取与写入审计都是可替换的接缝，便于单测注入假实现。
export type QaSink = RecallSink & {
  canRead(documentId: string): Promise<boolean>;
  pageHits(input: { documentId: string; pageNumber: number }): Promise<ChunkHit[]>;
  recordQuery(documentId: string | null, capability: string, metrics: QueryStats | null): Promise<unknown>;
  recordExternalBlocked?(documentId: string | null, reason: string): Promise<unknown>;
};

export type AskInput = { question: string; documentId?: string; history?: readonly Turn[] };
export type QaServiceOptions = { externalEmbedding?: boolean };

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

  // 统一入口：校验 → 确认可见性 → 外发合规判定 → 交给编排层「取数 + 一次归纳」→ 写审计。
  async ask(input: AskInput): Promise<AgentResult> {
    const question = input.question.trim();
    if (!question || [...question].length > QUESTION_MAX_CHARS) throw new DocumentError("invalid_query");
    const documentId = input.documentId ?? null;
    if (documentId !== null && (!UUID.test(documentId) || !await this.sink.canRead(documentId))) {
      throw new DocumentError("not_found");
    }

    // 实时读取可见资料并核验外发许可：范围内只要存在未批准外发或受限资料（解析失败 / 无正文的资料除外），
    // 就绝不把问题/元数据/片段送给外部模型。
    const visibleDocs = await this.listDocuments();
    const scopedDocs = documentId === null ? visibleDocs : visibleDocs.filter((doc) => doc.id === documentId);
    const blockedByPolicy = scopedDocs.some((doc) => !NO_EXTERNAL_CONTENT.has(doc.parseStatus) && !isExternalApproved(doc));
    const allowExternal = !blockedByPolicy;
    const effectiveLlm = allowExternal ? this.llm : null;
    const externalBlocked = blockedByPolicy && (Boolean(this.llm) || Boolean(this.options.externalEmbedding));

    const history = input.history ?? [];
    const scope = documentId ?? undefined;
    const retrieveScoped = async (query: string, scoped?: string) => {
      const embedding = await this.queryEmbedding(query, allowExternal);
      return retrieve(this.sink, this.crypto, { query, embedding, documentId: scoped });
    };
    const result = await orchestrate(
      { question, documentId, history },
      {
        listDocuments: async () => visibleDocs,
        retrieve: (query) => retrieveScoped(query, scope),
        // 按需取数：可按文件名把范围收窄到某一份资料，未给出则沿用会话范围。
        search: async ({ query, filename }) => {
          const target = filename ? resolveDocument(visibleDocs, filename) : null;
          if (filename && !target) return [];
          return retrieveScoped(query, target?.id ?? scope);
        },
        // 读某一页：取该页全部分块并解密拼接，找不到可读正文时返回 null。
        read: async ({ documentId: id, pageNumber }) => {
          const hits = await this.sink.pageHits({ documentId: id, pageNumber });
          const texts = hits.flatMap((hit) => {
            try {
              return [this.crypto.decrypt(hit.textCipher, {
                documentId: hit.documentId, jobId: hit.jobId, pageNumber: hit.pageNumber, chunkIndex: hit.chunkIndex,
              })];
            } catch { return []; }
          });
          return texts.length ? texts.join("\n") : null;
        },
        llm: effectiveLlm,
      },
    );
    if (externalBlocked) {
      await this.sink.recordExternalBlocked?.(documentId, "unapproved_or_restricted_document");
    }
    await this.sink.recordQuery(documentId, result.source ?? ASK_SOURCE, result.stats ?? null);
    return externalBlocked ? { ...result, externalBlocked: true } : result;
  }
}
