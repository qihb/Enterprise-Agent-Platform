// 生成（L1）大模型提供方契约。模型名随请求发出，便于日后换模型时分辨来源。
export type ChatMessage = { role: "system" | "user"; content: string };

export interface LlmProvider {
  readonly model: string;
  complete(messages: ChatMessage[]): Promise<string>;
}
