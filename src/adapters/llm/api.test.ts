import { describe, expect, it, vi } from "vitest";

const modulePath = "./api";
const base = { model: "deepseek-chat", baseUrl: "https://api.deepseek.com", apiKey: "secret-key" };
const jsonResponse = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const calls: { url: string; init: RequestInit }[] = [];
const recordingFetch = (respond: () => Response) => {
  calls.length = 0;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  });
};
const reply = (content: unknown) => jsonResponse({ choices: [{ message: { content } }] });

describe("API 大模型提供方", () => {
  it("以 OpenAI 兼容格式请求并返回文本", async () => {
    const fetchMock = recordingFetch(() => reply("答案是甲"));
    const { ApiLlm } = await import(modulePath);
    const text = await new ApiLlm({ ...base, fetch: fetchMock }).complete([{ role: "user", content: "问题" }]);
    expect(text).toBe("答案是甲");
    expect(calls[0].url).toBe("https://api.deepseek.com/chat/completions");
    expect(calls[0].init).toMatchObject({ method: "POST" });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer secret-key");
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
      model: "deepseek-chat", stream: false, messages: [{ role: "user", content: "问题" }],
    });
  });

  it("无密钥时不发送授权头", async () => {
    const fetchMock = recordingFetch(() => reply("答案"));
    const { ApiLlm } = await import(modulePath);
    await new ApiLlm({ ...base, apiKey: "", fetch: fetchMock }).complete([{ role: "user", content: "问题" }]);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("空消息不发请求", async () => {
    const fetchMock = vi.fn();
    const { ApiLlm } = await import(modulePath);
    expect(await new ApiLlm({ ...base, fetch: fetchMock }).complete([])).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["接口错误", () => jsonResponse({ error: "boom" }, false)],
    ["缺少内容", () => jsonResponse({ choices: [] })],
    ["空内容", () => reply("   ")],
    ["响应不可解析", () => ({ ok: true, json: async () => { throw new Error("bad json"); } }) as unknown as Response],
  ])("异常收敛为 llm_failed：%s", async (_name, respond) => {
    const { ApiLlm } = await import(modulePath);
    await expect(new ApiLlm({ ...base, fetch: recordingFetch(respond) }).complete([{ role: "user", content: "问题" }]))
      .rejects.toMatchObject({ code: "llm_failed" });
  });

  it("网络异常收敛为 llm_failed", async () => {
    const { ApiLlm } = await import(modulePath);
    const failing = vi.fn(async () => { throw new Error("network down"); });
    await expect(new ApiLlm({ ...base, fetch: failing as unknown as typeof fetch }).complete([{ role: "user", content: "问题" }]))
      .rejects.toMatchObject({ code: "llm_failed" });
  });
});
