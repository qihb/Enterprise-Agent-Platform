import { describe, expect, it, vi } from "vitest";
import { CLARIFY, DOCUMENTS_LIST, DOCUMENTS_QUERY, QA_ANSWER } from "./names";
import { fastPath, parseDecision, route } from "./router";
import type { Capability } from "./types";

// 路由候选能力：只需名字进目录，run 不会被调用。
const capability = (name: string): Capability => ({
  name, description: name, examples: [],
  run: async () => ({ level: "l0", found: false, answer: null, citations: [], reason: "found" }),
});
const candidates = [capability(DOCUMENTS_LIST), capability(DOCUMENTS_QUERY), capability(QA_ANSWER), capability(CLARIFY)];
const llm = (content: string) => ({ model: "m", complete: vi.fn(async () => content) });

describe("规则快路径", () => {
  it.each([
    "解析状态怎么样",
    "文件解析进度",
    "导入情况",
    "上传进度如何",
  ])("把显式状态问法「%s」直接判为资料查询", (question) => {
    expect(fastPath(question)).toBe(DOCUMENTS_QUERY);
  });

  it.each([
    "我可以看到哪些文件",
    "有哪些资料",
    "列出所有文档",
    "现在有几份资料",
    "资料清单",
    "文件列表",
  ])("把清单问法「%s」直接判为列出资料", (question) => {
    expect(fastPath(question)).toBe(DOCUMENTS_LIST);
  });

  it.each([
    "哪些文件正常解析了",
    "哪个文件解析失败了",
    "有哪些文件没解析成功",
  ])("含状态词的「%s」不进快路径，交给模型区分", (question) => {
    expect(fastPath(question)).toBeNull();
  });

  it("普通内容问法不进快路径", () => {
    expect(fastPath("报销制度怎么走")).toBeNull();
  });
});

describe("模型路由", () => {
  it("快路径命中时不再调用模型", async () => {
    const model = llm("不应被调用");
    const decision = await route("我有哪些资料", { llm: model, capabilities: candidates });
    expect(decision).toEqual({ capability: DOCUMENTS_LIST, params: {} });
    expect(model.complete).not.toHaveBeenCalled();
  });

  it("未配置模型时退回资料问答", async () => {
    await expect(route("报销制度怎么走", { llm: null, capabilities: candidates }))
      .resolves.toEqual({ capability: QA_ANSWER, params: {} });
  });

  it("采用模型选定的能力与参数", async () => {
    const model = llm('{"capability":"documents.query","params":{"status":"succeeded"},"confidence":0.9}');
    await expect(route("哪些文件正常解析了", { llm: model, capabilities: candidates }))
      .resolves.toEqual({ capability: DOCUMENTS_QUERY, params: { status: "succeeded" } });
  });

  it("把最近对话一并交给模型，供解析指代", async () => {
    const model = llm('{"capability":"qa.answer","confidence":0.9,"rewrite":"谢莺的工作经历"}');
    await route("那第二份呢", {
      llm: model, capabilities: candidates,
      history: [{ role: "user", content: "我有哪些资料" }, { role: "assistant", content: "共 2 份资料…" }],
    });
    const [messages] = (model.complete as ReturnType<typeof vi.fn>).mock.calls[0] as [{ content: string }[]];
    expect(messages[1].content).toContain("最近对话");
    expect(messages[1].content).toContain("我有哪些资料");
  });

  it("模型选不出能力时走澄清", async () => {
    const model = llm('{"capability":"","confidence":0}');
    await expect(route("你几岁了", { llm: model, capabilities: candidates }))
      .resolves.toEqual({ capability: CLARIFY, params: {} });
  });

  it("模型输出非法 JSON 时走澄清", async () => {
    const model = llm("这个问题我也不知道");
    await expect(route("你几岁了", { llm: model, capabilities: candidates }))
      .resolves.toEqual({ capability: CLARIFY, params: {} });
  });

  it("模型调用异常时退回资料问答，至少仍能检索", async () => {
    const model = { model: "m", complete: vi.fn(async () => { throw new Error("model down"); }) };
    await expect(route("报销制度怎么走", { llm: model, capabilities: candidates }))
      .resolves.toEqual({ capability: QA_ANSWER, params: {} });
  });
});

describe("路由决策校验", () => {
  it("能从夹杂文字的输出里提取 JSON", () => {
    const decision = parseDecision('好的：{"capability":"qa.answer","confidence":0.8} 完', candidates);
    expect(decision).toEqual({ capability: QA_ANSWER, params: {} });
  });

  it("能力名不在候选内时判为无效", () => {
    expect(parseDecision('{"capability":"mcp.search","confidence":0.9}', candidates)).toBeNull();
  });

  it("置信度低于阈值时判为无效", () => {
    expect(parseDecision('{"capability":"qa.answer","confidence":0.2}', candidates)).toBeNull();
  });

  it("缺省置信度按 1 处理", () => {
    expect(parseDecision('{"capability":"qa.answer"}', candidates)).toEqual({ capability: QA_ANSWER, params: {} });
  });

  it("非对象或非 JSON 一律判为无效", () => {
    expect(parseDecision("没有花括号", candidates)).toBeNull();
    expect(parseDecision("[1,2,3]", candidates)).toBeNull();
    expect(parseDecision('{"capability":"qa.answer"', candidates)).toBeNull();
  });

  it("保留改写问题，并截断超长内容", () => {
    const long = parseDecision(`{"capability":"qa.answer","confidence":0.9,"rewrite":"${"甲".repeat(500)}"}`, candidates);
    expect(long?.rewrite).toHaveLength(400);
    const kept = parseDecision('{"capability":"qa.answer","confidence":0.9,"rewrite":"  谢莺的工作经历  "}', candidates);
    expect(kept?.rewrite).toBe("谢莺的工作经历");
  });
});
