import type { KeywordHit, VectorHit } from "../../db/qa-repository";
import type { ChunkCrypto } from "./crypto";

// RRF：以 1/(k + 名次) 累加各召回路的名次，k 越大越弱化单路头名，避免任一路独裁。
export const RRF_K = 60;
// 每路各取多少候选参与融合；最终返回多少条由 limit 决定。
export const RECALL_PER_PATH = 20;
export const RESULT_LIMIT = 5;

export type RetrievedChunk = {
  documentId: string;
  filename: string;
  pageNumber: number;
  chunkIndex: number;
  score: number;
  text: string;
};

export type RecallSink = {
  keywordHits(input: { query: string; documentId?: string | null; limit: number }): Promise<KeywordHit[]>;
  vectorHits(input: { embedding: number[]; documentId?: string | null; limit: number }): Promise<VectorHit[]>;
};

const keyOf = (hit: { documentId: string; chunkIndex: number }) => `${hit.documentId}#${hit.chunkIndex}`;

// 纯函数：把若干「按名次排列的键列表」融合为带分的降序结果，便于单测与复用。
export function reciprocalRankFusion(rankings: string[][], k = RRF_K) {
  const scores = new Map<string, number>();
  for (const list of rankings) {
    list.forEach((key, index) => {
      scores.set(key, (scores.get(key) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores.entries()]
    .map(([key, score]) => ({ key, score }))
    .sort((left, right) => right.score - left.score || left.key.localeCompare(right.key));
}

// 双路召回 + RRF 融合；query 无嵌入时自动降级为纯关键词路。
export async function retrieve(
  sink: RecallSink, crypto: ChunkCrypto,
  input: { query: string; embedding: number[] | null; documentId?: string; perPath?: number; limit?: number },
): Promise<RetrievedChunk[]> {
  const query = input.query.trim();
  if (!query) return [];
  const perPath = input.perPath ?? RECALL_PER_PATH;
  const limit = input.limit ?? RESULT_LIMIT;
  const scope = input.documentId ?? null;

  const [keywordHits, vectorHits] = await Promise.all([
    sink.keywordHits({ query, documentId: scope, limit: perPath }),
    input.embedding && input.embedding.length
      ? sink.vectorHits({ embedding: input.embedding, documentId: scope, limit: perPath })
      : Promise.resolve([] as VectorHit[]),
  ]);

  const hits = new Map<string, KeywordHit | VectorHit>();
  for (const hit of keywordHits) hits.set(keyOf(hit), hit);
  for (const hit of vectorHits) if (!hits.has(keyOf(hit))) hits.set(keyOf(hit), hit);

  return reciprocalRankFusion([keywordHits.map(keyOf), vectorHits.map(keyOf)])
    .slice(0, limit)
    .flatMap(({ key, score }) => {
      const hit = hits.get(key);
      if (!hit) return [];
      let text: string;
      try {
        text = crypto.decrypt(hit.textCipher, {
          documentId: hit.documentId, jobId: hit.jobId,
          pageNumber: hit.pageNumber, chunkIndex: hit.chunkIndex,
        });
      } catch { return []; }
      return [{ documentId: hit.documentId, filename: hit.filename,
        pageNumber: hit.pageNumber, chunkIndex: hit.chunkIndex, score, text }];
    });
}
