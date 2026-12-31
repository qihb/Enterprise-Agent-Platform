import { randomUUID } from "node:crypto";
import { DocumentError } from "../modules/documents/errors";
import type { LocatorType } from "../modules/parsing/types";
import { ChatCrypto } from "../modules/qa/chat-crypto";
import type { SqlConnection, SqlPool } from "./repository";

// 单条消息正文上限，与迁移 CHECK 一致；超长答案截断后落库，避免记忆写入失败拖累问答。
export const CHAT_CONTENT_MAX = 4000;
// 打开窗口时还原的历史条数上限（近似 20 轮问答）。
export const CHAT_RESTORE_LIMIT = 40;
// 会话列表返回条数上限。
export const CHAT_SESSION_LIMIT = 50;
// 会话标题取首问前若干字；仅用于列表展示。
export const CHAT_TITLE_MAX = 30;
// 单条引用片段上限，仅用于压缩存储体积。
const CITATION_MAX = 20;
const SNIPPET_MAX = 500;
// 未压缩区间单次扫描上限，避免会话过长时一次拉取过多消息。
const UNCOMPRESSED_LIMIT = 400;

export type ChatRole = "user" | "assistant";

export type ChatCitation = {
  documentId: string;
  filename: string;
  blockIndex: number;
  locatorType: LocatorType;
  locatorLabel: string | null;
  chunkIndex: number;
  snippet: string;
};

export type ChatMessage = {
  id: string;
  role: ChatRole;
  content: string;
  citations: ChatCitation[] | null;
  // 本轮助手回复涉及的只读业务服务编号：服务停用 / 撤权后历史证据不再外发。
  serviceIds: string[] | null;
  createdAt: string;
};

export type ChatRound = {
  question: string;
  answer: string;
  citations: readonly ChatCitation[];
  serviceIds?: readonly string[];
};

export type ChatSession = { id: string; title: string; updatedAt: string; messageCount: number };

export type ChatSummary = { throughMessageId: string; summary: string; messageCount: number };

// 存量兜底会话没有标题时列表展示的默认名。
const DEFAULT_TITLE = "历史对话";

function clamp(text: string, max: number) {
  return [...text].length > max ? [...text].slice(0, max).join("") : text;
}

const LOCATOR_TYPES = new Set<LocatorType>(["page", "heading", "paragraph"]);

// 只保留结构完整的引用，并压缩片段长度；来源是我们自己的作答结果，仅作落库前的防御与瘦身。
// 兼容早期只存 pageNumber 的历史记录：缺 blockIndex 时按页块归位（PDF 页号即块序号）。
type StoredCitation = Partial<ChatCitation> & { pageNumber?: number };
function storedCitations(citations: readonly StoredCitation[]): ChatCitation[] {
  return citations.slice(0, CITATION_MAX).flatMap((citation) => {
    if (!citation || typeof citation.documentId !== "string" || typeof citation.filename !== "string"
      || !Number.isInteger(citation.chunkIndex) || typeof citation.snippet !== "string") return [];
    const blockIndex = Number.isInteger(citation.blockIndex) ? citation.blockIndex : citation.pageNumber;
    if (!Number.isInteger(blockIndex)) return [];
    const locatorType = citation.locatorType ?? "page";
    if (!LOCATOR_TYPES.has(locatorType)) return [];
    return [{
      documentId: citation.documentId,
      filename: citation.filename,
      blockIndex: blockIndex as number,
      locatorType,
      locatorLabel: typeof citation.locatorLabel === "string" ? citation.locatorLabel : null,
      chunkIndex: citation.chunkIndex as number,
      snippet: clamp(citation.snippet, SNIPPET_MAX),
    }];
  });
}

function readCitations(value: unknown): ChatCitation[] | null {
  if (!Array.isArray(value)) return null;
  const parsed = storedCitations(value as StoredCitation[]);
  return parsed.length ? parsed : null;
}

type MessageRow = {
  id: string;
  sessionId: string;
  role: ChatRole;
  content: string | null;
  contentCipher: Buffer | null;
  citations: unknown;
  serviceIds: string[] | null;
  createdAt: string;
};

// 多会话聊天记忆仓储：严格按登录用户隔离，消息与摘要只追加。
// 标题、消息正文与摘要统一以 AES-256-GCM 密文落库；读取层兼容存量明文行。
export class PgChat {
  private readonly crypto: ChatCrypto;
  constructor(
    private readonly pool: SqlPool,
    private readonly userKey: string,
    encryptionKey: string,
  ) {
    this.crypto = new ChatCrypto(encryptionKey);
  }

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

  private context(sessionId: string, id: string) {
    return { userKey: this.userKey, sessionId, id };
  }

  // 标题列解密：无密文（存量兜底会话）时回退默认名。密文损坏也回退，不让标题读取拖累列表。
  private titleOf(sessionId: string, cipher: Buffer | null): string {
    if (!cipher) return DEFAULT_TITLE;
    try {
      return this.crypto.decrypt(cipher, this.context(sessionId, sessionId)) || DEFAULT_TITLE;
    } catch {
      return DEFAULT_TITLE;
    }
  }

  private messageOf(row: MessageRow): ChatMessage | null {
    if (!row.contentCipher && !row.content) return null;
    const serviceIds = Array.isArray(row.serviceIds) && row.serviceIds.length ? row.serviceIds : null;
    if (row.contentCipher) {
      return {
        id: row.id, role: row.role,
        content: this.crypto.decrypt(row.contentCipher, this.context(row.sessionId, row.id)),
        citations: readCitations(row.citations), serviceIds, createdAt: row.createdAt,
      };
    }
    return {
      id: row.id, role: row.role, content: row.content ?? "",
      citations: readCitations(row.citations), serviceIds, createdAt: row.createdAt,
    };
  }

  async listSessions(limit = CHAT_SESSION_LIMIT): Promise<ChatSession[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > CHAT_SESSION_LIMIT) throw new DocumentError("database_failed");
    return this.read(async (client) => {
      const { rows } = await client.query<{ id: string; titleCipher: Buffer | null; updatedAt: string; messageCount: number }>(
        `SELECT s.id, s.title_cipher AS "titleCipher", s.updated_at::text AS "updatedAt",
          COUNT(m.id)::int AS "messageCount"
        FROM eap.chat_sessions s
        LEFT JOIN eap.chat_messages m ON m.session_id = s.id
        WHERE s.user_key = $1
        GROUP BY s.id
        ORDER BY s.updated_at DESC, s.id DESC LIMIT $2`, [this.userKey, limit]);
      return rows.map((row) => ({
        id: row.id, title: this.titleOf(row.id, row.titleCipher),
        updatedAt: row.updatedAt, messageCount: Number(row.messageCount),
      }));
    });
  }

  // 最近活跃的一条会话，供不传 sessionId 的读取接口保持向后兼容。
  async latestSession(): Promise<ChatSession | null> {
    const [session] = await this.listSessions(CHAT_SESSION_LIMIT);
    return session ?? null;
  }

  async findSession(id: string): Promise<ChatSession | null> {
    const sessions = await this.listSessions(CHAT_SESSION_LIMIT);
    return sessions.find((session) => session.id === id) ?? null;
  }

  async createSession(title: string | null): Promise<ChatSession> {
    if (title && [...title].length > CHAT_TITLE_MAX) throw new DocumentError("database_failed");
    const id = randomUUID();
    const cipher = title ? this.crypto.encrypt(title, this.context(id, id)) : null;
    return this.tx(async (client) => {
      const { rows } = await client.query<{ updatedAt: string }>(
        `INSERT INTO eap.chat_sessions (id, user_key, title_cipher, created_at, updated_at)
        VALUES ($1,$2,$3,clock_timestamp(),clock_timestamp())
        RETURNING updated_at::text AS "updatedAt"`, [id, this.userKey, cipher]);
      return { id, title: title || DEFAULT_TITLE, updatedAt: rows[0]!.updatedAt, messageCount: 0 };
    });
  }

  // 删除单个会话：越权（非本用户名下）一律返回 false，级联删除其消息与摘要。
  async deleteSession(id: string): Promise<boolean> {
    return this.tx(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "DELETE FROM eap.chat_sessions WHERE id = $1 AND user_key = $2 RETURNING id", [id, this.userKey]);
      return rows.length > 0;
    });
  }

  // 取某会话最近 limit 条消息，按时间正序返回最旧在前。
  async recent(sessionId: string, limit: number): Promise<ChatMessage[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > CHAT_RESTORE_LIMIT) throw new DocumentError("database_failed");
    return this.read(async (client) => {
      const { rows } = await client.query<MessageRow>(`SELECT id, session_id AS "sessionId", role, content,
        content_cipher AS "contentCipher", citations, service_ids AS "serviceIds", created_at::text AS "createdAt"
        FROM eap.chat_messages WHERE user_key = $1 AND session_id = $2
        ORDER BY created_at DESC, id DESC LIMIT $3`, [this.userKey, sessionId, limit]);
      return rows.reverse().flatMap((row) => { const message = this.messageOf(row); return message ? [message] : []; });
    });
  }

  // 追加一轮问答：问题必写；答案为空（未找到 / 无正文）时只留问题，避免写入空正文。
  // 同一事务内两次插入用 clock_timestamp() 显式取时，保证 created_at 递增、顺序可复现。
  // 若该会话尚无标题，用首问前 30 字加密回填，同时刷新会话活跃时间。
  // 助手回复另记本轮涉及的只读业务服务编号（至多 20 个）：停用 / 撤权后历史证据不再外发；不落业务正文。
  async appendRound(sessionId: string, round: ChatRound) {
    const question = clamp(round.question.trim(), CHAT_CONTENT_MAX);
    if (!question) return;
    const answer = clamp(round.answer.trim(), CHAT_CONTENT_MAX);
    const citations = answer ? storedCitations(round.citations) : [];
    const serviceIds = answer ? [...new Set(round.serviceIds ?? [])].slice(0, 20) : [];
    const title = clamp(question, CHAT_TITLE_MAX);
    const titleCipher = this.crypto.encrypt(title, this.context(sessionId, sessionId));
    return this.tx(async (client) => {
      const touched = await client.query<{ id: string }>(
        `UPDATE eap.chat_sessions SET title_cipher = COALESCE(title_cipher, $2), updated_at = clock_timestamp()
        WHERE id = $1 AND user_key = $3 RETURNING id`, [sessionId, titleCipher, this.userKey]);
      if (!touched.rows.length) throw new DocumentError("not_found");
      const userId = randomUUID();
      await client.query(`INSERT INTO eap.chat_messages (id,user_key,session_id,role,content,content_cipher,citations,created_at)
        VALUES ($1,$2,$3,'user',NULL,$4,NULL,clock_timestamp())`,
      [userId, this.userKey, sessionId, this.crypto.encrypt(question, this.context(sessionId, userId))]);
      if (!answer) return;
      const answerId = randomUUID();
      await client.query(`INSERT INTO eap.chat_messages (id,user_key,session_id,role,content,content_cipher,citations,service_ids,created_at)
        VALUES ($1,$2,$3,'assistant',NULL,$4,$5,$6,clock_timestamp())`,
      [answerId, this.userKey, sessionId, this.crypto.encrypt(answer, this.context(sessionId, answerId)),
        citations.length ? JSON.stringify(citations) : null, serviceIds.length ? serviceIds : null]);
    });
  }

  // 该会话最新一条滚动摘要，供上下文装配使用。
  async latestSummary(sessionId: string): Promise<ChatSummary | null> {
    return this.read(async (client) => {
      const { rows } = await client.query<{ id: string; throughMessageId: string; summaryCipher: Buffer; messageCount: number }>(
        `SELECT id, through_message_id AS "throughMessageId", summary_cipher AS "summaryCipher",
          message_count AS "messageCount"
        FROM eap.chat_summaries WHERE user_key = $1 AND session_id = $2
        ORDER BY created_at DESC, id DESC LIMIT 1`, [this.userKey, sessionId]);
      const row = rows[0];
      if (!row) return null;
      return {
        throughMessageId: row.throughMessageId,
        summary: this.crypto.decrypt(row.summaryCipher, this.context(sessionId, row.id)),
        messageCount: Number(row.messageCount),
      };
    });
  }

  // 摘要点之后仍未压缩的消息（时间正序），用于判断是否需要再压缩。
  async uncompressedMessages(sessionId: string): Promise<ChatMessage[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<MessageRow>(`SELECT id, session_id AS "sessionId", role, content,
        content_cipher AS "contentCipher", citations, service_ids AS "serviceIds", created_at::text AS "createdAt"
        FROM eap.chat_messages WHERE user_key = $1 AND session_id = $2
        ORDER BY created_at, id LIMIT $3`, [this.userKey, sessionId, UNCOMPRESSED_LIMIT]);
      const messages = rows.flatMap((row) => { const message = this.messageOf(row); return message ? [message] : []; });
      const { rows: summaryRows } = await client.query<{ throughMessageId: string }>(
        `SELECT through_message_id AS "throughMessageId" FROM eap.chat_summaries
        WHERE user_key = $1 AND session_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1`, [this.userKey, sessionId]);
      const through = summaryRows[0]?.throughMessageId;
      if (!through) return messages;
      const cut = messages.findIndex((message) => message.id === through);
      return cut >= 0 ? messages.slice(cut + 1) : messages;
    });
  }

  // 追加一条滚动摘要（只追加、不更新）。
  async appendSummary(input: { sessionId: string; throughMessageId: string; messageCount: number; summary: string }) {
    if (input.messageCount < 1) throw new DocumentError("database_failed");
    const id = randomUUID();
    const cipher = this.crypto.encrypt(input.summary, this.context(input.sessionId, id));
    return this.tx(async (client) => {
      await client.query(`INSERT INTO eap.chat_summaries
        (id,user_key,session_id,through_message_id,summary_cipher,message_count,created_at)
        VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`,
      [id, this.userKey, input.sessionId, input.throughMessageId, cipher, input.messageCount]);
    });
  }
}
