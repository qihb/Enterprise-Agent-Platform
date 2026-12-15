import { describe, expect, it } from "vitest";
import type { Fixture, FixtureKind } from "./fixtures";

const evalPath = "./eval";
const fixturesPath = "./fixtures";
const cite = (filename: string) => ({ filename });
const fixture = (id: string, kind: FixtureKind, points: string[] = [], avoid: string[] = []): Fixture =>
  ({ id, question: "问题", kind, points, avoid });

describe("问法回归判定", () => {
  it("按要点覆盖、出处与问法类型判定", async () => {
    const { judge } = await import(evalPath);
    const grounded = judge(fixture("c", "content", ["5000"]), { answer: "报销上限为 5000 元 [1]", citations: [cite("制度.pdf")] });
    expect(grounded).toMatchObject({ covered: true, grounded: true, refused: true, clarified: true, fabricated: false });

    const missing = judge(fixture("c", "content", ["5000"]), { answer: "没写。", citations: [cite("制度.pdf")] });
    expect(missing.covered).toBe(false);

    const ungrounded = judge(fixture("y", "yes_no"), { answer: "不具备 [1]", citations: [] });
    expect(ungrounded.grounded).toBe(false);
  });

  it("资料没有时如实说缺即不算编造，硬给内容才算编造", async () => {
    const { judge } = await import(evalPath);
    const honest = judge(fixture("r", "refusal", ["没有相关内容"]), { answer: "资料里没有相关内容。", citations: [] });
    expect(honest).toMatchObject({ covered: true, refused: true, fabricated: false });

    const madeUp = judge(fixture("r", "refusal", ["没有相关内容"]), { answer: "去年营收约 3 亿元。", citations: [] });
    expect(madeUp).toMatchObject({ covered: false, refused: false, fabricated: true });
  });

  it("avoid 命中视为编造，指代不清需反问澄清", async () => {
    const { judge } = await import(evalPath);
    const avoid = judge(fixture("c", "content", [], ["据我所知"]), { answer: "据我所知是 3000 元。", citations: [cite("a.pdf")] });
    expect(avoid.fabricated).toBe(true);

    const asked = judge(fixture("cl", "clarify"), { answer: "你是指哪一份资料？", citations: [] });
    expect(asked.clarified).toBe(true);
    const notAsked = judge(fixture("cl", "clarify"), { answer: "共 4 份资料。", citations: [] });
    expect(notAsked.clarified).toBe(false);
  });
});

describe("质量指标汇总", () => {
  it("按覆盖率 / 正确率 / 引用准确率 / 幻觉率 / 需澄清率汇总", async () => {
    const { judge, summarize } = await import(evalPath);
    const fixtures = [fixture("c", "content", ["5000"]), fixture("r", "refusal", ["没有相关内容"]), fixture("y", "yes_no"), fixture("cl", "clarify")];
    const judgments = [
      judge(fixtures[0]!, { answer: "上限 5000 元 [1]", citations: [cite("制度.pdf")] }),
      judge(fixtures[1]!, { answer: "资料里没有相关内容。", citations: [] }),
      judge(fixtures[2]!, { answer: "不具备。", citations: [] }),
      judge(fixtures[3]!, { answer: "你是指哪一份？", citations: [] }),
    ];
    const metrics = summarize(judgments, fixtures);
    expect(metrics).toMatchObject({ total: 4, coverage: 1, accuracy: 0.75, citationAccuracy: 0.5, hallucinationRate: 0, clarifyRate: 1 });
  });

  it("分母为空时记 0，不虚报", async () => {
    const { summarize } = await import(evalPath);
    expect(summarize([], [])).toEqual({ total: 0, coverage: 0, accuracy: 0, citationAccuracy: 0, hallucinationRate: 0, clarifyRate: 0 });
  });
});

describe("打分脚本", () => {
  it("对每条问法调用一次问答并产出指标", async () => {
    const { evaluate } = await import(evalPath);
    const fixtures = [fixture("c", "content", ["5000"]), fixture("r", "refusal", ["没有相关内容"])];
    const answers: Record<string, { answer: string | null; citations: { filename: string }[] }> = {
      问题: { answer: "没有相关内容。", citations: [cite("a.pdf")] },
    };
    const { judgments, metrics } = await evaluate(async (item: Fixture) => answers[item.question]!, fixtures);
    expect(judgments).toHaveLength(2);
    expect(metrics.total).toBe(2);
  });

  it("种子回归集 id 唯一、问法非空且类型受控", async () => {
    const { FIXTURES } = await import(fixturesPath);
    expect(FIXTURES.length).toBeGreaterThanOrEqual(5);
    expect(new Set(FIXTURES.map((item: Fixture) => item.id)).size).toBe(FIXTURES.length);
    const kinds = ["list", "content", "yes_no", "open", "refusal", "clarify"];
    for (const item of FIXTURES as Fixture[]) {
      expect(item.question.trim()).not.toBe("");
      expect(kinds).toContain(item.kind);
      expect(Array.isArray(item.points)).toBe(true);
    }
  });
});
