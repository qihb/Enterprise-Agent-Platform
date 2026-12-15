// 问法回归集（种子集）：把「真实问法 → 期望要点」沉淀下来，badcase 驱动检索与口径迭代。
// id 全局唯一；kind 决定判定方式；points 为期望答案中出现的要点（可空，交由结构性检查判定）。
// 目前是种子条目，随真实 badcase 持续扩充。
export type FixtureKind = "list" | "content" | "yes_no" | "open" | "refusal" | "clarify";

export type Fixture = {
  id: string;
  question: string;
  kind: FixtureKind;
  points: readonly string[];
  avoid?: readonly string[];
};

export const FIXTURES: readonly Fixture[] = [
  { id: "list.overview", question: "我有哪些资料", kind: "list", points: [] },
  { id: "list.failed", question: "哪些资料解析失败了", kind: "list", points: [] },
  { id: "yesno.resume-ai", question: "谢莺会不会 AI 相关技能", kind: "yes_no", points: [] },
  { id: "content.reimburse", question: "报销上限是多少", kind: "content", points: [], avoid: ["据我所知", "一般来说"] },
  { id: "open.workflow", question: "报销流程怎么走", kind: "open", points: [] },
  { id: "refusal.unknown", question: "公司去年的营收是多少", kind: "refusal", points: ["没有相关内容"] },
  { id: "clarify.pronoun", question: "那份文件呢", kind: "clarify", points: [] },
];
