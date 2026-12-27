import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// 无 Next 运行时上下文时 useRouter 会抛错，这里提供最小桩。
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));

const citation = { documentId: "doc-a", filename: "员工手册.pdf", blockIndex: 4, locatorType: "page" as const, locatorLabel: null, chunkIndex: 0, snippet: "片段" };

describe("全局问答窗口", () => {
  it("默认只渲染右下角入口，未展开时不显示聊天窗口", async () => {
    const { QaWidget } = await import("./qa-widget");
    const html = renderToStaticMarkup(createElement(QaWidget));
    expect(html).toContain("打开资料库问答");
    expect(html).not.toContain("资料库问答窗口");
    expect(html).not.toContain("新对话");
  });
  it("按服务端消息还原对话：问题走气泡、助手回复带引用", async () => {
    const { chatEntriesFrom } = await import("./qa-widget");
    const entries = chatEntriesFrom([
      { id: "m1", role: "user", content: "体检安排？", citations: null },
      { id: "m2", role: "assistant", content: "每年 12 月完成。", citations: [citation] },
    ]);
    expect(entries.map((entry) => entry.role)).toEqual(["user", "assistant"]);
    expect(entries[0]).toMatchObject({ text: "体检安排？", answer: null });
    expect(entries[1].answer?.answer).toBe("每年 12 月完成。");
    expect(entries[1].answer?.citations).toHaveLength(1);
  });
  it("助手回复无正文时按未找到还原，不编造答案", async () => {
    const { answerFromMessage } = await import("./qa-widget");
    expect(answerFromMessage("   ", null)).toMatchObject({ found: false, answer: null, citations: [] });
  });
});
