// 语义指纹（embedding）提供方契约。模型名与版本随向量一起落库，便于日后换模型时分辨。
export interface EmbeddingProvider {
  readonly model: string;
  readonly version: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}
