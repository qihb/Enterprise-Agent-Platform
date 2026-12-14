import { describe, expect, it } from "vitest";
import { DOCUMENTS_LIST, QA_ANSWER, route } from "./router";

describe("意图路由", () => {
  it.each([
    "我可以看到哪些文件",
    "有哪些资料",
    "列出所有文档",
    "现在有几份资料",
    "资料清单",
    "文件列表",
  ])("把「%s」判为列出资料的意图", (question) => {
    expect(route(question)).toBe(DOCUMENTS_LIST);
  });

  it.each([
    "员工体检怎么安排",
    "报销制度的流程是什么",
    "苹果是什么",
    "请总结第 3 页内容",
  ])("把「%s」落到资料问答", (question) => {
    expect(route(question)).toBe(QA_ANSWER);
  });
});
