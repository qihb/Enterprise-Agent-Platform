import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { HISTORY_MAX_TURNS, historyFrom, questionFrom, wantsStream } from "./http";

const request = (body: string, type = "application/json") => new Request("http://127.0.0.1:3000/api/query", {
  method: "POST", headers: { "content-type": type }, body,
});

describe("问答请求解析", () => {
  it("读取问题与历史会话", async () => {
    const { question, history } = await questionFrom(request(JSON.stringify({
      question: "那第二份呢",
      history: [{ role: "user", content: "我有哪些资料" }, { role: "assistant", content: "共 4 份" }],
    })));
    expect(question).toBe("那第二份呢");
    expect(history).toEqual([{ role: "user", content: "我有哪些资料" }, { role: "assistant", content: "共 4 份" }]);
  });

  it("非 JSON 请求被拒绝", async () => {
    await expect(questionFrom(request("question=苹果", "text/plain")))
      .rejects.toMatchObject({ code: "invalid_query" });
  });

  it("缺少 question 字段被拒绝", async () => {
    await expect(questionFrom(request(JSON.stringify({ q: "苹果" }))))
      .rejects.toMatchObject({ code: "invalid_query" });
  });

  it("history 缺省或非数组时视为空", async () => {
    expect(await questionFrom(request(JSON.stringify({ question: "苹果" }))))
      .toEqual({ question: "苹果", history: [], sessionId: null });
    expect((await questionFrom(request(JSON.stringify({ question: "苹果", history: "x" })))).history).toEqual([]);
  });

  it("携带合法 sessionId 时保留，非法或缺失按未指定处理", async () => {
    const id = randomUUID();
    expect((await questionFrom(request(JSON.stringify({ question: "苹果", sessionId: id })))).sessionId).toBe(id);
    expect((await questionFrom(request(JSON.stringify({ question: "苹果", sessionId: "not-a-uuid" })))).sessionId).toBeNull();
  });

  it("Accept: text/event-stream 时判定为流式", () => {
    const stream = new Request("http://127.0.0.1:3000/api/query", { method: "POST", headers: { accept: "text/event-stream" } });
    expect(wantsStream(stream)).toBe(true);
    expect(wantsStream(request("{}"))).toBe(false);
  });
});

describe("历史会话清洗", () => {
  it("丢掉非法角色、非文本与空内容", () => {
    expect(historyFrom([
      { role: "system", content: "系统" },
      { role: "user", content: 123 },
      { role: "assistant", content: "   " },
      { role: "user", content: "有效" },
    ])).toEqual([{ role: "user", content: "有效" }]);
  });

  it("只保留最近若干轮", () => {
    const many = Array.from({ length: HISTORY_MAX_TURNS + 5 }, (_, index) => ({ role: "user", content: `第${index}问` }));
    const turns = historyFrom(many);
    expect(turns).toHaveLength(HISTORY_MAX_TURNS);
    expect(turns[0].content).toBe("第5问");
  });

  it("截断超长内容", () => {
    const [turn] = historyFrom([{ role: "user", content: "甲".repeat(1200) }]);
    expect(turn.content).toHaveLength(1000);
  });

  it("非数组输入返回空", () => {
    expect(historyFrom(null)).toEqual([]);
    expect(historyFrom({ role: "user" })).toEqual([]);
  });
});
