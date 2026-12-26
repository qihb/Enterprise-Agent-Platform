// 生成（L1）大模型提供方契约。模型名随请求发出，便于日后换模型时分辨来源。
export type ChatRole = "system" | "user" | "assistant" | "tool";

// OpenAI 原生工具调用：assistant 通过 tool_calls 申请取数，tool 角色回填结果。
export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

// 标准多轮消息：固定 system 前缀 + user / assistant（可携带 tool_calls）交替 + tool 回填。
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

// OpenAI 原生工具声明（function 类型），名称需满足 [a-zA-Z0-9_-]{1,64}。
export type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

// 真实用量：命中前缀缓存的输入单独计价，故单列 cachedTokens。
export type TokenUsage = { promptTokens: number; completionTokens: number; cachedTokens: number };

export type CompletionResult = {
  content: string;
  toolCalls: ToolCall[];
  usage: TokenUsage | null;
};

export type CompleteOptions = {
  tools?: readonly ToolDefinition[];
  maxTokens?: number;
  signal?: AbortSignal;
  // 提供 onDelta 即启用流式：增量文本逐段回调，结束后返回完整内容与用量。
  onDelta?: (delta: string) => void;
};

export interface LlmProvider {
  readonly model: string;
  complete(messages: readonly ChatMessage[], options?: CompleteOptions): Promise<CompletionResult>;
}
