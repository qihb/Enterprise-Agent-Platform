import { randomUUID } from "node:crypto";
import { DocumentError } from "../modules/documents/errors";
import type { SqlConnection, SqlPool } from "./repository";

// 单条消息正文上限，与迁移 CHECK 一致；超长答案截断后落库，避免记忆写入失败拖累问答。
export const CHAT_CONTENT_MAX = 4000;
// 打开窗口时还原的历史条数上限（近似 20 轮问答）。
export const CHAT_RESTORE_LIMIT = 40;
// 单条引用片段上限，仅用于压缩存储体积。
const CITATION_MAX = 20;
const SNIPPET_MAX = 500;

export type ChatRole = "user" | "assistant";

export type ChatCitation = {
  documentId: string;
  filename: string;
  pageNumber: number;
  chunkIndex: number;
  snippet: string;
};

export type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  citations: ChatCitation[] | null;
  createdAt: string;
};

export type ChatRound = { question: string; answer: string; citations: readonly ChatCitation[] };

function clamp(text: string, max: number) {
  return [...text].length > max ? [...text].slice(0, max).join("") : text;
}

// 只保留结构完整的引用，并压缩片段长度；来源是我们自己的作答结果，仅作落库前的防御与瘦身。
function storedCitations(citations: readonly ChatCitation[]): ChatCitation[] {
  return citations.slice(0, CITATION_MAX).flatMap((citation) => {
    if (!citation || typeof citation.documentId !== "string" || typeof citation.filename !== "string"
      || !Number.isInteger(citation.pageNumber) || !Number.isInteger(citation.chunkIndex)
      || typeof citation.snippet !== "string") return [];
    return [{
      documentId: citation.documentId,
      filename: citation.filename,
      pageNumber: citation.pageNumber,
      chunkIndex: citation.chunkIndex,
      snippet: clamp(citation.snippet, SNIPPET_MAX),
    }];
  });
}

function readCitations(value: unknown): ChatCitation[] | null {
  if (!Array.isArray(value)) return null;
  const parsed = storedCitations(value as ChatCitation[]);
  return parsed.length ? parsed : null;
}

// 聊天记忆仓储：按登录用户隔离，只追加。取最近若干轮按时间正序返回，供窗口还原与历史续聊。
export class PgChat {
  constructor(
    private readonly pool: SqlPool,
    private readonly userKey: string,
  ) {}

  private async tx<T>(run: (client: SqlConnection) => Promise<T>): Promise<T> {
    let client: SqlConnection | undefined;
    let committing = false;
    let destroy = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      const result = await run(client);
      committing = true;
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client?.query("ROLLBACK"); } catch { destroy = true; }
      if (committing) throw new DocumentError("save_uncertain");
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally { client?.release(destroy); }
  }

  private async read<T>(run: (client: SqlConnection) => Promise<T>): Promise<T> {
    let client: SqlConnection | undefined;
    try {
      client = await this.pool.connect();
      return await run(client);
    } catch (error) {
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally { client?.release(); }
  }

  // 取该用户最近 limit 条消息，按时间正序返回最旧在前。
  async recent(limit: number): Promise<ChatMessage[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > CHAT_RESTORE_LIMIT) throw new DocumentError("database_failed");
    return this.read(async (client) => {
      const { rows } = await client.query<ChatMessage>(`SELECT id, role, content, citations,
        created_at::text AS "createdAt"
        FROM eap.chat_messages WHERE user_key = $1
        ORDER BY created_at DESC, id DESC LIMIT $2`, [this.userKey, limit]);
      return rows.reverse().map((row) => ({ ...row, citations: readCitations(row.citations) }));
    });
  }

  // 追加一轮问答：问题必写；答案为空（未找到 / 无正文）时只留问题，避免写入空正文。
  // 同一事务内两次插入用 clock_timestamp() 显式取时，保证 created_at 递增、顺序可复现
  //（now() 在同一事务里取值相同，会让同轮问答排序不稳定）。
  async appendRound(round: ChatRound) {
    const question = clamp(round.question.trim(), CHAT_CONTENT_MAX);
    if (!question) return;
    const answer = clamp(round.answer.trim(), CHAT_CONTENT_MAX);
    const citations = answer ? storedCitations(round.citations) : [];
    return this.tx(async (client) => {
      await client.query(`INSERT INTO eap.chat_messages (id,user_key,role,content,citations,created_at)
        VALUES ($1,$2,'user',$3,NULL,clock_timestamp())`, [randomUUID(), this.userKey, question]);
      if (!answer) return;
      await client.query(`INSERT INTO eap.chat_messages (id,user_key,role,content,citations,created_at)
        VALUES ($1,$2,'assistant',$3,$4,clock_timestamp())`,
      [randomUUID(), this.userKey, answer, citations.length ? JSON.stringify(citations) : null]);
    });
  }

  // 清空该用户全部消息（「新对话」）。
  async clear() {
    return this.tx(async (client) => {
      await client.query("DELETE FROM eap.chat_messages WHERE user_key = $1", [this.userKey]);
    });
  }
}
