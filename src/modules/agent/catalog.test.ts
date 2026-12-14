import { describe, expect, it } from "vitest";
import { capabilityCatalog } from "./catalog";
import { CLARIFY, DOCUMENTS_LIST, QA_ANSWER } from "./names";
import type { Capability } from "./types";

const capability = (name: string, description: string, examples: string[]): Capability => ({
  name, description, examples,
  run: async () => ({ level: "l0", found: false, answer: null, citations: [], reason: "found" }),
});

describe("能力目录", () => {
  it("逐条列出能力的名字、说明与示例，供模型选择", () => {
    const text = capabilityCatalog([
      capability(DOCUMENTS_LIST, "列出资料清单", ["我有哪些资料", "文件列表"]),
      capability(QA_ANSWER, "在正文里检索作答", ["报销制度怎么走"]),
    ]);
    expect(text).toContain("- documents.list：列出资料清单；例如「我有哪些资料」「文件列表」");
    expect(text).toContain("- qa.answer：在正文里检索作答；例如「报销制度怎么走」");
  });

  it("澄清不进目录，避免被当成可选答案能力", () => {
    expect(capabilityCatalog([capability(CLARIFY, "反问澄清", [])])).toBe("");
  });

  it("没有示例时省略示例段", () => {
    expect(capabilityCatalog([capability(QA_ANSWER, "在正文里检索作答", [])]))
      .toBe("- qa.answer：在正文里检索作答");
  });
});
