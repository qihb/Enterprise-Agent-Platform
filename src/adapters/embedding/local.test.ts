import { describe, expect, it, vi } from "vitest";

const modulePath = "./local";
const base = { model: "Xenova/bge-small-zh-v1.5", dimensions: 512, host: "https://huggingface.co", cacheDir: "/tmp/eap-embed" };

const vector = (dimensions: number, value = 0.1) => Array.from({ length: dimensions }, () => value);

describe("本地语义指纹提供方", () => {
  it("按条数返回定长向量，并暴露模型与版本", async () => {
    const load = vi.fn(async () => async (texts: string[]) => ({ tolist: () => texts.map(() => vector(512)) }));
    const { LocalEmbedding } = await import(modulePath);
    const provider = new LocalEmbedding({ ...base, load });
    const vectors = await provider.embed(["第一段", "第二段"]);
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toHaveLength(512);
    expect(provider).toMatchObject({ model: base.model, dimensions: 512 });
    expect(provider.version).toBe("local-cls-normalized-v1");
  });

  it("空输入直接返回空数组且不加载模型", async () => {
    const load = vi.fn();
    const { LocalEmbedding } = await import(modulePath);
    expect(await new LocalEmbedding({ ...base, load }).embed([])).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });

  it("模型只加载一次，后续调用复用", async () => {
    const load = vi.fn(async () => async (texts: string[]) => ({ tolist: () => texts.map(() => vector(512)) }));
    const { LocalEmbedding } = await import(modulePath);
    const provider = new LocalEmbedding({ ...base, load });
    await provider.embed(["甲"]);
    await provider.embed(["乙"]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("维度不符时明确失败，不返回错向量", async () => {
    const load = async () => async (texts: string[]) => ({ tolist: () => texts.map(() => vector(256)) });
    const { LocalEmbedding } = await import(modulePath);
    await expect(new LocalEmbedding({ ...base, load }).embed(["甲"]))
      .rejects.toMatchObject({ code: "embedding_failed" });
  });

  it("推理异常统一收敛为 embedding_failed", async () => {
    const load = async () => { throw new Error("onnx exploded"); };
    const { LocalEmbedding } = await import(modulePath);
    await expect(new LocalEmbedding({ ...base, load }).embed(["甲"]))
      .rejects.toMatchObject({ code: "embedding_failed" });
  });
});
