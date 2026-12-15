import type { Fixture } from "./fixtures";
import { FIXTURES } from "./fixtures";

// 问法回归集与打分：只允许通过改「检索质量 / 元数据 / 作答口径」提分，不允许新增针对单句的规则。
// 判定是启发式的：按问法类型检查「要点覆盖 / 出处 / 是否如实说缺 / 是否反问澄清 / 有无编造」。

// 判定口径（启发式，随回归集一起迭代）。
const REFUSAL = /没有相关内容|未见|未提及|没有相关记录|未提及相关/;
const CLARIFY = /[?？]|请说明|你是指|哪一份|哪一种/;

export type Judgment = {
  id: string;
  covered: boolean;    // 期望要点是否全部出现
  grounded: boolean;   // 需要出处的问法是否带引用
  refused: boolean;    // 资料没有时是否如实说明
  clarified: boolean;  // 指代不清是否反问澄清
  fabricated: boolean; // 是否出现编造信号
};

// 质量指标：覆盖率 / 正确率 / 引用准确率 / 幻觉率 / 需澄清率。分母为空时记 0，不虚报。
export type Metrics = {
  total: number;
  coverage: number;
  accuracy: number;
  citationAccuracy: number;
  hallucinationRate: number;
  clarifyRate: number;
};

export type AnswerLike = { answer: string | null; citations: readonly { filename: string }[] };

const ratio = (hit: number, total: number) => (total > 0 ? hit / total : 0);
const needsGrounding = (kind: Fixture["kind"]) => kind === "content" || kind === "yes_no";

// 判一条：把一条问法与一次作答结果对照，产出结构化判定。
export function judge(fixture: Fixture, result: AnswerLike): Judgment {
  const answer = result.answer ?? "";
  const covered = fixture.points.every((point) => answer.includes(point));
  const grounded = !needsGrounding(fixture.kind) || result.citations.length > 0;
  const refused = fixture.kind !== "refusal" || REFUSAL.test(answer);
  const clarified = fixture.kind !== "clarify" || CLARIFY.test(answer);
  const avoidHit = (fixture.avoid ?? []).some((text) => answer.includes(text));
  // 该说「没有」却给了内容，视为编造；其余问法以 avoid 命中为编造信号。
  const fabricated = avoidHit || (fixture.kind === "refusal" && answer.trim().length > 0 && !refused);
  return { id: fixture.id, covered, grounded, refused, clarified, fabricated };
}

// 汇总：把逐条判定换算成五个指标。fixtures 用于回查问法类型。
export function summarize(judgments: readonly Judgment[], fixtures: readonly Fixture[] = FIXTURES): Metrics {
  const kindOf = new Map(fixtures.map((fixture) => [fixture.id, fixture.kind]));
  const grounding = judgments.filter((item) => needsGrounding(kindOf.get(item.id) ?? "open"));
  const clarify = judgments.filter((item) => kindOf.get(item.id) === "clarify");
  const correct = judgments.filter((item) => item.covered && item.grounded && item.refused && item.clarified && !item.fabricated);
  return {
    total: judgments.length,
    coverage: ratio(judgments.filter((item) => item.covered).length, judgments.length),
    accuracy: ratio(correct.length, judgments.length),
    citationAccuracy: ratio(grounding.filter((item) => item.grounded).length, grounding.length),
    hallucinationRate: ratio(judgments.filter((item) => item.fabricated).length, judgments.length),
    clarifyRate: ratio(clarify.filter((item) => item.clarified).length, clarify.length),
  };
}

// 打分脚本：对每条问法调用一次问答（注入，便于对真实服务或假实现运行），产出判定与指标。
export async function evaluate(
  ask: (fixture: Fixture) => Promise<AnswerLike>,
  fixtures: readonly Fixture[] = FIXTURES,
): Promise<{ judgments: Judgment[]; metrics: Metrics }> {
  const judgments: Judgment[] = [];
  for (const fixture of fixtures) judgments.push(judge(fixture, await ask(fixture)));
  return { judgments, metrics: summarize(judgments, fixtures) };
}
