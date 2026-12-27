import { describe, expect, it, vi } from "vitest";
import type { LlmProvider } from "../../adapters/llm/types";
import type { Turn } from "../agent/types";
import { rewriteQuestion } from "./rewrite";

const llm = (content: string): LlmProvider => ({
  model: "m",
  complete: vi.fn(async () => ({ content, toolCalls: [], usage: null })),
});

const history: Turn[] = [
  { role: "user", content: "我有哪些资料" },
  { role: "assistant", content: "共 4 份资料" },
];

describe("追问改写与话题门控", () => {
  it("首次提问（无历史）视为新话题，且不调用辅助模型", async () => {
    const model = llm("x");
    const result = await rewriteQuestion({ question: "苹果", history: [], llm: model });
    expect(result).toEqual({ query: "苹果", newTopic: true });
    expect(model.complete).not.toHaveBeenCalled();
  });

  it("有历史但没有辅助模型时保留历史，不再当新话题", async () => {
    expect(await rewriteQuestion({ question: "那第二份呢", history, llm: null }))
      .toEqual({ query: "那第二份呢", newTopic: false });
  });

  it("改写失败时保留历史，回退原问题", async () => {
    const failing: LlmProvider = { model: "m", complete: vi.fn(async () => { throw new Error("timeout"); }) };
    expect(await rewriteQuestion({ question: "那第二份呢", history, llm: failing }))
      .toEqual({ query: "那第二份呢", newTopic: false });
  });

  it("输出无法解析为 JSON 时保留历史，回退原问题", async () => {
    expect(await rewriteQuestion({ question: "那第二份呢", history, llm: llm("随便一段话") }))
      .toEqual({ query: "那第二份呢", newTopic: false });
  });

  it("改写成功时用独立检索词，并按模型判定的话题开关", async () => {
    expect(await rewriteQuestion({ question: "那第二份呢", history, llm: llm('{"query":"资料详情","newTopic":false}') }))
      .toEqual({ query: "资料详情", newTopic: false });
    expect(await rewriteQuestion({ question: "换话题", history, llm: llm('{"query":"天气","newTopic":true}') }))
      .toEqual({ query: "天气", newTopic: true });
  });
});
