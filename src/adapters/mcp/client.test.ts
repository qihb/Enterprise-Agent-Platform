import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { SdkMcpCaller, type McpCallInput } from "./client";

// 只读 MCP 客户端：这里用真实的 SDK 服务端（同 /api/mock-oa）通过注入 fetch 直连，
// 覆盖「结构化内容优先、文本 JSON 回退、失败一律收敛为结果码」三条主路径，避免走真实网络。

const ENDPOINT = "http://127.0.0.1:3000/api/mcp-test";
const IDENTITY_HEADER = "x-eap-identity";

type TextBlock = { type: "text"; text: string };
type ToolReply = { content: TextBlock[]; structuredContent?: Record<string, unknown>; isError?: boolean };

const handlerFor = (reply: (args: Record<string, unknown>) => ToolReply) => {
  const server = new McpServer({ name: "test-server", version: "1.0.0" });
  server.registerTool(
    "expense_claim_get",
    {
      title: "查询报销单",
      description: "只读查询报销单",
      inputSchema: fromJsonSchema<{ claimNo?: string }>({
        type: "object",
        properties: { claimNo: { type: "string" } },
        additionalProperties: false,
      }),
    },
    (args) => reply(args as Record<string, unknown>),
  );
  return createMcpHandler(() => server);
};

const fetchOf = (handler: ReturnType<typeof createMcpHandler>): typeof globalThis.fetch =>
  ((input: RequestInfo | URL, init?: RequestInit) => handler.fetch(new Request(input as string, init))) as typeof globalThis.fetch;

const input = (over: Partial<McpCallInput> = {}): McpCallInput => ({
  endpoint: ENDPOINT,
  operation: "expense_claim_get",
  args: { claimNo: "BX-1" },
  identity: "identity-token",
  identityHeader: IDENTITY_HEADER,
  timeoutMs: 3000,
  ...over,
});

describe("只读 MCP 客户端", () => {
  it("优先采用结构化内容", async () => {
    const handler = handlerFor(() => ({
      content: [{ type: "text", text: "{\"status\":\"ok\"}" }],
      structuredContent: { status: "ok", fields: { claimNo: "BX-1" } },
    }));
    const outcome = await new SdkMcpCaller({ fetch: fetchOf(handler), connectTimeoutMs: 3000 }).call(input());
    expect(outcome).toEqual({ status: "ok", data: { status: "ok", fields: { claimNo: "BX-1" } } });
  });

  it("远端只回文本时按 JSON 解析", async () => {
    const handler = handlerFor(() => ({
      content: [{ type: "text", text: JSON.stringify({ status: "not_found" }) }],
    }));
    const outcome = await new SdkMcpCaller({ fetch: fetchOf(handler), connectTimeoutMs: 3000 }).call(input());
    expect(outcome).toEqual({ status: "ok", data: { status: "not_found" } });
  });

  it("远端回非 JSON 文本时退化为原文", async () => {
    const handler = handlerFor(() => ({ content: [{ type: "text", text: "plain text" }] }));
    const outcome = await new SdkMcpCaller({ fetch: fetchOf(handler), connectTimeoutMs: 3000 }).call(input());
    expect(outcome).toEqual({ status: "ok", data: { raw: "plain text" } });
  });

  it("远端标记错误收敛为 invalid_response", async () => {
    const handler = handlerFor(() => ({ content: [{ type: "text", text: "boom" }], isError: true }));
    const outcome = await new SdkMcpCaller({ fetch: fetchOf(handler), connectTimeoutMs: 3000 }).call(input());
    expect(outcome).toEqual({ status: "error", code: "invalid_response" });
  });

  it("把一次性身份凭证随请求头发给远端", async () => {
    const seen: string[] = [];
    const handler = handlerFor(() => ({ content: [{ type: "text", text: "{\"status\":\"ok\"}" }], structuredContent: { status: "ok" } }));
    const fetchMock = (async (requestInput: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(requestInput as string, init);
      const token = request.headers.get(IDENTITY_HEADER);
      if (token) seen.push(token);
      return handler.fetch(request);
    }) as typeof globalThis.fetch;
    await new SdkMcpCaller({ fetch: fetchMock, connectTimeoutMs: 3000 }).call(input({ identity: "token-abc" }));
    expect(seen).toContain("token-abc");
  });

  it("把自定义请求头（如 Bearer 凭证）随请求带给远端，身份头优先", async () => {
    const seen: Record<string, string | null> = {};
    const handler = handlerFor(() => ({ content: [{ type: "text", text: "{\"status\":\"ok\"}" }], structuredContent: { status: "ok" } }));
    const fetchMock = (async (requestInput: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(requestInput as string, init);
      seen.authorization = request.headers.get("authorization");
      seen.identity = request.headers.get(IDENTITY_HEADER);
      return handler.fetch(request);
    }) as typeof globalThis.fetch;
    const caller = new SdkMcpCaller({ fetch: fetchMock, connectTimeoutMs: 3000 });
    await caller.call(input({ headers: { authorization: "Bearer afxp-token", [IDENTITY_HEADER]: "spoofed" } }));
    expect(seen.authorization).toBe("Bearer afxp-token");
    // 身份头最后写入，覆盖自定义头里的同名伪造值。
    expect(seen.identity).toBe("identity-token");
  });

  it("网络不可达收敛为 unreachable", async () => {
    const failing = (async () => { throw new Error("network down"); }) as unknown as typeof globalThis.fetch;
    const outcome = await new SdkMcpCaller({ fetch: failing, connectTimeoutMs: 3000 }).call(input());
    expect(outcome).toEqual({ status: "error", code: "unreachable" });
  });

  it("超时收敛为 timeout", async () => {
    const hanging = ((_requestInput: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })) as typeof globalThis.fetch;
    const outcome = await new SdkMcpCaller({ fetch: hanging, connectTimeoutMs: 60 }).call(input({ timeoutMs: 60 }));
    expect(outcome).toEqual({ status: "error", code: "timeout" });
  });
});
