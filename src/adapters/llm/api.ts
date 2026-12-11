import { DocumentError } from "../../modules/documents/errors";
import type { LlmConfig } from "../../db/config";
import type { ChatMessage, LlmProvider } from "./types";

// OpenAI 兼容 /chat/completions 接口；本地或外部服务皆可，凭据只读自服务端配置。
export type ApiLlmOptions = Pick<LlmConfig, "model" | "baseUrl" | "apiKey"> & {
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
};

export class ApiLlm implements LlmProvider {
  readonly model: string;
  private readonly options: ApiLlmOptions;

  constructor(options: ApiLlmOptions) {
    this.options = options;
    this.model = options.model;
  }

  async complete(messages: ChatMessage[]) {
    if (!messages.length) return "";
    const request = this.options.fetch ?? globalThis.fetch;
    const response = await request(`${this.options.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {}),
      },
      body: JSON.stringify({ model: this.model, messages, temperature: 0, stream: false }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 30000),
    }).catch(() => { throw new DocumentError("llm_failed"); });
    if (!response.ok) throw new DocumentError("llm_failed");
    const payload = await response.json().catch(() => null) as { choices?: { message?: { content?: string } }[] } | null;
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) throw new DocumentError("llm_failed");
    return content.trim();
  }
}
