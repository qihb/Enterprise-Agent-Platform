import { describe, expect, it, vi } from "vitest";

const modulePath = "./api";
const base = { model: "bge-m3", dimensions: 4, baseUrl: "https://embed.example/v1", apiKey: "secret-key" };
const jsonResponse = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const calls: { url: string; init: RequestInit }[] = [];
const recordingFetch = (respond: () => Response) => {
  calls.length = 0;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  });
};

describe("API 语义指纹提供方", () => {
  it("以 OpenAI 兼容格式请求并按索引归位", async () => {
    const fetchMock = recordingFetch(() => jsonResponse({ data: [
      { index: 1, embedding: [4, 4, 4, 4] }, { index: 0, embedding: [1, 1, 1, 1] },
    ] }));
    const { ApiEmbedding } = await import(modulePath);
    const vectors = await new ApiEmbedding({ ...base, fetch: fetchMock }).embed(["甲", "乙"]);
    expect(vectors).toEqual([[1, 1, 1, 1], [4, 4, 4, 4]]);
    expect(calls[0].url).toBe("https://embed.example/v1/embeddings");
    expect(calls[0].init).toMatchObject({ method: "POST" });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer secret-key");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ model: "bge-m3", input: ["甲", "乙"] });
  });

  it("空输入不发请求", async () => {
    const fetchMock = vi.fn();
    const { ApiEmbedding } = await import(modulePath);
    expect(await new ApiEmbedding({ ...base, fetch: fetchMock }).embed([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("无密钥时不发送授权头", async () => {
    const fetchMock = recordingFetch(() => jsonResponse({ data: [{ index: 0, embedding: [1, 1, 1, 1] }] }));
    const { ApiEmbedding } = await import(modulePath);
    await new ApiEmbedding({ ...base, apiKey: "", fetch: fetchMock }).embed(["甲"]);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it.each([
    ["接口错误", () => jsonResponse({ error: "boom" }, false)],
    ["维度不符", () => jsonResponse({ data: [{ index: 0, embedding: [1, 1] }] })],
    ["条数不符", () => jsonResponse({ data: [{ index: 0, embedding: [1, 1, 1, 1] }] })],
    ["响应不可解析", () => ({ ok: true, json: async () => { throw new Error("bad json"); } }) as unknown as Response],
  ])("异常收敛为 embedding_failed：%s", async (_name, respond) => {
    const { ApiEmbedding } = await import(modulePath);
    await expect(new ApiEmbedding({ ...base, fetch: recordingFetch(respond) }).embed(["甲", "乙"]))
      .rejects.toMatchObject({ code: "embedding_failed" });
  });

  it("网络异常收敛为 embedding_failed", async () => {
    const { ApiEmbedding } = await import(modulePath);
    const failing = vi.fn(async () => { throw new Error("network down"); });
    await expect(new ApiEmbedding({ ...base, fetch: failing as unknown as typeof fetch }).embed(["甲"]))
      .rejects.toMatchObject({ code: "embedding_failed" });
  });
});
