import { ApiLlm } from "../../adapters/llm/api";
import type { LlmProvider } from "../../adapters/llm/types";
import type { LlmConfig } from "../../db/config";

// 密钥留空即视为未启用 L1 生成，返回 null，问答自动降级为只返回检索片段（L0）。
export function llmProvider(config: LlmConfig): LlmProvider | null {
  return config.apiKey ? new ApiLlm(config) : null;
}
