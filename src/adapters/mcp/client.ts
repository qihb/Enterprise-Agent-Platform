import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

// 只读 MCP 客户端封装：用官方 SDK v2 的 Streamable HTTP 传输调用远端登记的只读操作。
// 约束：只发起 tools/call，不写、不审批、不代办；失败一律收敛为结果码，绝不抛出打断问答。

export type McpCallFailure = "timeout" | "unreachable" | "invalid_response";

export type McpCallOutcome =
  | { status: "ok"; data: unknown }
  | { status: "error"; code: McpCallFailure };

export type McpCallInput = {
  endpoint: string;
  operation: string;
  args: Record<string, unknown>;
  // 服务端为当前员工签发的一次性身份凭证，随请求头发给业务系统。
  identity: string;
  identityHeader: string;
  // 服务访问凭证等自定义请求头（如 Authorization: Bearer …）；与身份头合并，身份头优先。
  headers?: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
};

export interface McpCaller {
  call(input: McpCallInput): Promise<McpCallOutcome>;
}

function textContent(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const texts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") texts.push(text);
    }
  }
  return texts.length ? texts.join("\n") : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export class SdkMcpCaller implements McpCaller {
  // connectTimeoutMs 为传输层连接 / 握手超时上限（环境变量配置）；操作本身的超时由契约给出。
  // fetch 可注入（与其它适配层一致），便于单测替换传输而不走真实网络。
  constructor(private readonly options: { connectTimeoutMs?: number; fetch?: typeof globalThis.fetch } = {}) {}

  async call(input: McpCallInput): Promise<McpCallOutcome> {
    const connectTimeoutMs = Math.max(this.options.connectTimeoutMs ?? input.timeoutMs, input.timeoutMs);
    // 合并自定义请求头与平台自签身份头：身份头最后写入，确保不被覆盖。
    const headers = { ...(input.headers ?? {}), [input.identityHeader]: input.identity };
    const transport = new StreamableHTTPClientTransport(new URL(input.endpoint), {
      requestInit: { headers },
      redirectPolicy: "same-origin",
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
    });
    const client = new Client({ name: "enterprise-agent-platform", version: "1.0.0" });
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), connectTimeoutMs);
    const signals = [timeoutController.signal, input.signal].filter((item): item is AbortSignal => Boolean(item));
    const signal = AbortSignal.any(signals);
    try {
      await client.connect(transport, { timeout: connectTimeoutMs, signal });
      const result = await client.callTool(
        { name: input.operation, arguments: input.args },
        { timeout: input.timeoutMs, signal },
      );
      // 优先取结构化内容；远端只回文本时退化为按 JSON 解析。
      if (result.structuredContent !== undefined) return { status: "ok", data: result.structuredContent };
      const text = textContent(result.content);
      if (text === null || result.isError) return { status: "error", code: "invalid_response" };
      return { status: "ok", data: parseJson(text) ?? { raw: text } };
    } catch (error) {
      const aborted = timeoutController.signal.aborted
        || (error instanceof Error && error.name === "AbortError");
      return { status: "error", code: aborted ? "timeout" : "unreachable" };
    } finally {
      clearTimeout(timer);
      // 每次取数独立建连、用完即断，避免跨员工复用连接导致身份串号。
      await client.close().catch(() => {});
    }
  }
}
