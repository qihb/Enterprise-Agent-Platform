import { describe, expect, it, vi } from "vitest";

const modulePath = "./api";
const base = { model: "deepseek-chat", baseUrl: "https://api.deepseek.com", apiKey: "secret-key" };
const jsonResponse = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const sseResponse = (frames: string[]) => new Response(frames.join(""), {
  status: 200, headers: { "content-type": "text/event-stream" },
});
const frame = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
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
  it("以 OpenAI 兼容格式请求并返回文本、工具与用量", async () => {
    const fetchMock = recordingFetch(() => jsonResponse({
      choices: [{ message: { content: "答案是甲" } }],
      usage: { prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 8 } },
    }));
    const { ApiLlm } = await import(modulePath);
    const result = await new ApiLlm({ ...base, fetch: fetchMock }).complete([{ role: "user", content: "问题" }]);
    expect(result).toEqual({ content: "答案是甲", toolCalls: [], usage: { promptTokens: 12, completionTokens: 3, cachedTokens: 8 } });
    expect(calls[0].url).toBe("https://api.deepseek.com/chat/completions");
    expect(calls[0].init).toMatchObject({ method: "POST" });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer secret-key");
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({
      model: "deepseek-chat", stream: false, messages: [{ role: "user", content: "问题" }],
    });
  });

  it("解析原生 tool_calls 并透传工具声明与输出上限", async () => {
    const fetchMock = recordingFetch(() => jsonResponse({
      choices: [{ message: { content: "", tool_calls: [{ id: "call_1", function: { name: "documents.list", arguments: "{\"type\":\"合同\"}" } }] } }],
    }));
    const { ApiLlm } = await import(modulePath);
    const tools = [{ type: "function" as const, function: { name: "documents.list", description: "清单", parameters: { type: "object" } } }];
    const result = await new ApiLlm({ ...base, fetch: fetchMock })
      .complete([{ role: "user", content: "有哪些合同" }], { tools, maxTokens: 1024 });
    expect(result.toolCalls).toEqual([{ id: "call_1", type: "function", function: { name: "documents.list", arguments: "{\"type\":\"合同\"}" } }]);
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({ max_tokens: 1024, tool_choice: "auto", tools });
  });

  it("流式逐段回调增量文本并从末帧读取用量", async () => {
    const fetchMock = recordingFetch(() => sseResponse([
      frame({ choices: [{ delta: { content: "答" } }] }),
      frame({ choices: [{ delta: { content: "案" } }] }),
      frame({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } } }),
      "data: [DONE]\n\n",
    ]));
    const { ApiLlm } = await import(modulePath);
    const deltas: string[] = [];
    const result = await new ApiLlm({ ...base, fetch: fetchMock })
      .complete([{ role: "user", content: "问题" }], { onDelta: (delta: string) => deltas.push(delta) });
    expect(deltas).toEqual(["答", "案"]);
    expect(result).toEqual({ content: "答案", toolCalls: [], usage: { promptTokens: 10, completionTokens: 2, cachedTokens: 4 } });
    expect(JSON.parse(calls[0].init.body as string)).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it("流式 tool_calls 按 index 增量拼装", async () => {
    const fetchMock = recordingFetch(() => sseResponse([
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "documents.list", arguments: "{\"type\"" } }] } }] }),
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ":\"合同\"}" } }] } }] }),
      "data: [DONE]\n\n",
    ]));
    const { ApiLlm } = await import(modulePath);
    const result = await new ApiLlm({ ...base, fetch: fetchMock })
      .complete([{ role: "user", content: "有哪些合同" }], { onDelta: () => undefined });
    expect(result.toolCalls).toEqual([{ id: "call_1", type: "function", function: { name: "documents.list", arguments: "{\"type\":\"合同\"}" } }]);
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
    expect(await new ApiLlm({ ...base, fetch: fetchMock }).complete([])).toEqual({ content: "", toolCalls: [], usage: null });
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
