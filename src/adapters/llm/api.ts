import { DocumentError } from "../../modules/documents/errors";
import type { LlmConfig } from "../../db/config";
import type {
  ChatMessage,
  CompleteOptions,
  CompletionResult,
  LlmProvider,
  TokenUsage,
  ToolCall,
} from "./types";

// OpenAI 兼容 /chat/completions 接口；本地或外部服务皆可，凭据只读自服务端配置。
export type ApiLlmOptions = Pick<LlmConfig, "model" | "baseUrl" | "apiKey"> & {
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
};

type RawUsage = {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown } | null;
};
type RawToolCall = { id?: unknown; function?: { name?: unknown; arguments?: unknown } | null };

function normalizeUsage(raw: unknown): TokenUsage | null {
  if (!raw || typeof raw !== "object") return null;
  const usage = raw as RawUsage;
  const promptTokens = Number(usage.prompt_tokens);
  const completionTokens = Number(usage.completion_tokens);
  if (!Number.isFinite(promptTokens) || !Number.isFinite(completionTokens)) return null;
  const cached = Number(usage.prompt_tokens_details?.cached_tokens ?? 0);
  return { promptTokens, completionTokens, cachedTokens: Number.isFinite(cached) ? cached : 0 };
}

function normalizeToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item: RawToolCall, index) => {
    const name = typeof item?.function?.name === "string" ? item.function.name : "";
    if (!name) return [];
    const args = typeof item?.function?.arguments === "string" ? item.function.arguments : "";
    const id = typeof item.id === "string" && item.id ? item.id : `call_${index}`;
    return [{ id, type: "function" as const, function: { name, arguments: args } }];
  });
}

// 流式分片的 tool_calls 以 index 增量拼装：id / name 可能只出现一次，arguments 逐段拼接。
type PartialToolCall = { id: string; name: string; args: string };

function assembleToolCalls(partials: Map<number, PartialToolCall>): ToolCall[] {
  return [...partials.entries()].sort((left, right) => left[0] - right[0]).flatMap(([index, partial]) => {
    if (!partial.name) return [];
    return [{
      id: partial.id || `call_${index}`,
      type: "function" as const,
      function: { name: partial.name, arguments: partial.args },
    }];
  });
}

export class ApiLlm implements LlmProvider {
  readonly model: string;
  private readonly options: ApiLlmOptions;

  constructor(options: ApiLlmOptions) {
    this.options = options;
    this.model = options.model;
  }

  async complete(messages: readonly ChatMessage[], options: CompleteOptions = {}): Promise<CompletionResult> {
    if (!messages.length) return { content: "", toolCalls: [], usage: null };
    const request = this.options.fetch ?? globalThis.fetch;
    const streaming = Boolean(options.onDelta);
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 60000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const body = {
      model: this.model,
      messages,
      temperature: 0,
      stream: streaming,
      ...(streaming ? { stream_options: { include_usage: true } } : {}),
      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      ...(options.tools?.length ? { tools: options.tools, tool_choice: "auto" } : {}),
    };
    const response = await request(`${this.options.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    }).catch((error) => {
      if (signal.aborted) throw error;
      throw new DocumentError("llm_failed");
    });
    if (!response.ok) throw new DocumentError("llm_failed");
    if (streaming) return this.readStream(response, signal, options.onDelta!);
    const payload = await response.json().catch(() => null) as {
      choices?: { message?: { content?: unknown; tool_calls?: unknown } }[];
      usage?: unknown;
    } | null;
    const message = payload?.choices?.[0]?.message;
    const content = typeof message?.content === "string" ? message.content.trim() : "";
    const toolCalls = normalizeToolCalls(message?.tool_calls);
    if (!content && !toolCalls.length) throw new DocumentError("llm_failed");
    return { content, toolCalls, usage: normalizeUsage(payload?.usage) };
  }

  // 逐段读取 SSE：增量文本即时回吐，tool_calls 按 index 增量拼装，用量从末帧读取。
  private async readStream(response: Response, signal: AbortSignal, onDelta: (delta: string) => void): Promise<CompletionResult> {
    if (!response.body) throw new DocumentError("llm_failed");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let usage: TokenUsage | null = null;
    const partials = new Map<number, PartialToolCall>();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let chunk: {
            choices?: { delta?: { content?: unknown; tool_calls?: unknown } }[];
            usage?: unknown;
          };
          try { chunk = JSON.parse(payload); } catch { continue; }
          if (chunk.usage) usage = normalizeUsage(chunk.usage) ?? usage;
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;
          if (typeof delta.content === "string" && delta.content) {
            content += delta.content;
            onDelta(delta.content);
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const item of delta.tool_calls as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } }[]) {
              const index = Number(item?.index ?? 0);
              const current = partials.get(index) ?? { id: "", name: "", args: "" };
              if (typeof item?.id === "string" && item.id) current.id = item.id;
              if (typeof item?.function?.name === "string") current.name += item.function.name;
              if (typeof item?.function?.arguments === "string") current.args += item.function.arguments;
              partials.set(index, current);
            }
          }
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      throw new DocumentError("llm_failed");
    }
    const toolCalls = assembleToolCalls(partials);
    if (!content.trim() && !toolCalls.length) throw new DocumentError("llm_failed");
    return { content: content.trim(), toolCalls, usage };
  }
}
