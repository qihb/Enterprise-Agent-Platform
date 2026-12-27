import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl } from "./config";
import type { PgChat as PgChatType } from "./chat-repository";
import type { SqlPool } from "./repository";

type Pool = SqlPool & { query<T = Record<string, unknown>>(sql: string, args?: unknown[]): Promise<{ rows: T[] }>; end(): Promise<void> };
const urls = [process.env.EAP_TEST_MIGRATION_URL, process.env.EAP_TEST_APP_URL];
const encryptionKey = process.env.DOCUMENT_ENCRYPTION_KEY;
const modulePath = "./chat-repository";
let admin: Pool;
let app: Pool;
const users: string[] = [];
const userKey = () => { const value = `test:${randomUUID()}`; users.push(value); return value; };
const citation = () => ({ documentId: randomUUID(), filename: "手册.pdf", blockIndex: 3, locatorType: "page" as const, locatorLabel: null, chunkIndex: 0, snippet: "单笔上限 5000 元" });

describe.skipIf(urls.some((url) => !url) || !encryptionKey)("真实多会话聊天记忆（仅专用测试库）", () => {
  beforeAll(async () => {
    for (const url of urls) if (new URL(databaseUrl(url)).pathname !== "/eap_v1_test") throw new Error("仅允许测试库");
    const { Pool } = createRequire(import.meta.url)("pg");
    admin = new Pool({ connectionString: urls[0], max: 1 });
    app = new Pool({ connectionString: urls[1], max: 3, statement_timeout: 5000 });
  });
  afterEach(async () => {
    const owned = users.splice(0);
    if (owned.length) await admin.query("DELETE FROM eap.chat_sessions WHERE user_key = ANY($1::text[])", [owned]);
  });
  afterAll(async () => { await app?.end(); await admin?.end(); });

  const chat = async (user: string): Promise<PgChatType> => {
    const { PgChat } = await import(modulePath);
    return new PgChat(app, user, encryptionKey!);
  };

  it("新建与列举会话按用户隔离，标题密文落库且可解密", async () => {
    const store = await chat(userKey());
    const created = await store.createSession("第一段问题摘要");
    expect(created).toMatchObject({ title: "第一段问题摘要", messageCount: 0 });
    const list = await store.listSessions();
    expect(list.map((session) => session.id)).toEqual([created.id]);
    expect(list[0]!.title).toBe("第一段问题摘要");
    const rows = (await admin.query<{ title_cipher: Buffer | null }>(
      "SELECT title_cipher FROM eap.chat_sessions WHERE id = $1", [created.id])).rows;
    expect(rows[0]!.title_cipher).toBeInstanceOf(Buffer);
    // 另一个用户看不到、也删不掉该会话。
    const other = await chat(userKey());
    expect(await other.listSessions()).toEqual([]);
    expect(await other.deleteSession(created.id)).toBe(false);
  });

  it("追加一轮问答：正文加密落库、明文列为空，按序读回并回填标题", async () => {
    const store = await chat(userKey());
    const created = await store.createSession(null);
    await store.appendRound(created.id, { question: "报销上限是多少", answer: "单笔上限 5000 元", citations: [citation()] });
    const rows = (await admin.query<{ role: string; content: string | null; content_cipher: Buffer | null }>(
      "SELECT role, content, content_cipher FROM eap.chat_messages WHERE session_id = $1 ORDER BY created_at, id", [created.id])).rows;
    expect(rows.map((row) => row.role)).toEqual(["user", "assistant"]);
    expect(rows.every((row) => row.content === null && row.content_cipher instanceof Buffer)).toBe(true);
    const recent = await store.recent(created.id, 40);
    expect(recent.map((message) => message.content)).toEqual(["报销上限是多少", "单笔上限 5000 元"]);
    expect(recent[1]!.citations?.[0]).toMatchObject({ filename: "手册.pdf", blockIndex: 3 });
    expect((await store.findSession(created.id))?.messageCount).toBe(2);
    expect((await store.findSession(created.id))?.title).toBe("报销上限是多少");
  });

  it("会话之间互相隔离：读不到别条会话的消息", async () => {
    const store = await chat(userKey());
    const a = await store.createSession(null);
    const b = await store.createSession(null);
    await store.appendRound(a.id, { question: "A 的问题", answer: "A 的答案", citations: [] });
    expect((await store.recent(a.id, 40)).map((message) => message.content)).toEqual(["A 的问题", "A 的答案"]);
    expect(await store.recent(b.id, 40)).toEqual([]);
  });

  it("滚动摘要只追加，未压缩消息按摘要点裁剪", async () => {
    const store = await chat(userKey());
    const created = await store.createSession(null);
    await store.appendRound(created.id, { question: "问题一", answer: "答案一", citations: [] });
    await store.appendRound(created.id, { question: "问题二", answer: "答案二", citations: [] });
    const messages = await store.recent(created.id, 40);
    const through = messages[1]!.id;
    await store.appendSummary({ sessionId: created.id, throughMessageId: through, messageCount: 2, summary: "早前聊了报销额度" });
    expect(await store.latestSummary(created.id)).toMatchObject({ throughMessageId: through, messageCount: 2, summary: "早前聊了报销额度" });
    expect((await store.uncompressedMessages(created.id)).map((message) => message.content)).toEqual(["问题二", "答案二"]);
    const rows = (await admin.query<{ summary_cipher: Buffer }>(
      "SELECT summary_cipher FROM eap.chat_summaries WHERE session_id = $1", [created.id])).rows;
    expect(rows[0]!.summary_cipher).toBeInstanceOf(Buffer);
  });

  it("删除会话级联清除其消息与摘要", async () => {
    const store = await chat(userKey());
    const created = await store.createSession(null);
    await store.appendRound(created.id, { question: "问", answer: "答", citations: [] });
    const messages = await store.recent(created.id, 40);
    await store.appendSummary({ sessionId: created.id, throughMessageId: messages[0]!.id, messageCount: 1, summary: "摘要" });
    expect(await store.deleteSession(created.id)).toBe(true);
    expect(await store.listSessions()).toEqual([]);
    const rows = (await admin.query<{ m: string; s: string }>(
      `SELECT (SELECT count(*) FROM eap.chat_messages WHERE session_id = $1)::text AS m,
        (SELECT count(*) FROM eap.chat_summaries WHERE session_id = $1)::text AS s`, [created.id])).rows;
    expect(rows[0]).toEqual({ m: "0", s: "0" });
  });
});
