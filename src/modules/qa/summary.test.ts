import { describe, expect, it, vi } from "vitest";
import type { LlmProvider } from "../../adapters/llm/types";
import type { Turn } from "../agent/types";
import { compressiblePending, SUMMARIZE_KEEP_RECENT, SUMMARIZE_THRESHOLD, summarizeTurns } from "./summary";

const llm = (content: string): LlmProvider => ({
  model: "m",
  complete: vi.fn(async () => ({ content, toolCalls: [], usage: null })),
});

const turns: Turn[] = [
  { role: "user", content: "我有哪些资料" },
  { role: "assistant", content: "共 4 份资料" },
];

describe("滚动摘要", () => {
  it("没有辅助模型或没有可压缩内容时返回 null，不落库", async () => {
    expect(await summarizeTurns({ history: turns, llm: null })).toBeNull();
    expect(await summarizeTurns({ history: [], llm: llm("x") })).toBeNull();
  });

  it("带上一条摘要一起合并：提示里同时包含旧摘要与新的较早对话", async () => {
    const model = llm("合并后的摘要");
    const result = await summarizeTurns({ history: turns, previousSummary: "用户问过资料数量，答：共 4 份。", llm: model });
    expect(result).toBe("合并后的摘要");
    const [messages] = (model.complete as ReturnType<typeof vi.fn>).mock.calls[0] as [{ content: string }[]];
    expect(messages[1].content).toContain("共 4 份");
    expect(messages[1].content).toContain("我有哪些资料");
  });

  it("没有上一条摘要时不提示合并", async () => {
    const model = llm("摘要");
    await summarizeTurns({ history: turns, llm: model });
    const [messages] = (model.complete as ReturnType<typeof vi.fn>).mock.calls[0] as [{ content: string }[]];
    expect(messages[1].content).not.toContain("已有摘要");
  });

  it("摘要失败不影响主流程，返回 null", async () => {
    const failing: LlmProvider = { model: "m", complete: vi.fn(async () => { throw new Error("down"); }) };
    expect(await summarizeTurns({ history: turns, llm: failing })).toBeNull();
  });
});

describe("压缩区间规划（摘要与历史去重叠）", () => {
  const seq = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it("末尾最近若干条保留给历史窗口，只返回较早的部分", () => {
    const pending = seq(SUMMARIZE_KEEP_RECENT + SUMMARIZE_THRESHOLD + 2);
    const compressible = compressiblePending(pending);
    expect(compressible).toEqual(pending.slice(0, pending.length - SUMMARIZE_KEEP_RECENT));
    expect(compressible.length).toBe(SUMMARIZE_THRESHOLD + 2);
  });

  it("未超过保留条数时没有可压缩内容", () => {
    expect(compressiblePending(seq(SUMMARIZE_KEEP_RECENT))).toEqual([]);
    expect(compressiblePending(seq(3))).toEqual([]);
  });
});
