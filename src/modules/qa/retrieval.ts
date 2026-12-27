import type { KeywordHit, VectorHit } from "../../db/qa-repository";
import type { LocatorType } from "../parsing/types";
import type { ChunkCrypto } from "./crypto";

// RRF：以 1/(k + 名次) 累加各召回路的名次，k 越大越弱化单路头名，避免任一路独裁。
export const RRF_K = 60;
// 每路各取多少候选参与融合；最终返回多少条由 limit 决定。
export const RECALL_PER_PATH = 20;
export const RESULT_LIMIT = 5;
// 重排权重：覆盖率加成与单路名次（约 1/61）同量级，能改写近似并列，但不压过双路命中的强信号。
export const RERANK_WEIGHT = 0.01;

export type RetrievedChunk = {
  documentId: string;
  filename: string;
  blockIndex: number;
  locatorType: LocatorType;
  locatorLabel: string | null;
  chunkIndex: number;
  score: number;
  text: string;
};

export type RecallSink = {
  keywordHits(input: { query: string; documentId?: string | null; limit: number }): Promise<KeywordHit[]>;
  vectorHits(input: { embedding: number[]; documentId?: string | null; limit: number }): Promise<VectorHit[]>;
};

const keyOf = (hit: { documentId: string; chunkIndex: number }) => `${hit.documentId}#${hit.chunkIndex}`;

// 轻量分词：中文按二元切分（无需外部分词器），拉丁/数字按词切分，用于查询覆盖率重排。
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
export function queryTokens(query: string): string[] {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  const tokens = new Set<string>(text.match(/[a-z0-9]+/g) ?? []);
  const chars = [...text].filter((char) => CJK.test(char));
  for (let index = 0; index + 1 < chars.length; index++) tokens.add(chars[index]! + chars[index + 1]!);
  if (!tokens.size) tokens.add(text);
  return [...tokens];
}

// 查询覆盖率：查询词元在正文里出现的比例（0–1），中文短查询即使整体 trigram 相似度偏低也能被抬升。
export function coverage(query: string, text: string): number {
  const tokens = queryTokens(query);
  if (!tokens.length) return 0;
  const lowered = text.toLowerCase();
  return tokens.filter((token) => lowered.includes(token)).length / tokens.length;
}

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

  // 先按 RRF 取「候选池」（limit 的两倍，至少 limit），再解密并做覆盖率重排后截断：
  // 只在有限候选上解密与重排，成本不随命中数增长，红线（不带全文）不被破坏。
  const candidates: { chunk: RetrievedChunk; rerank: number }[] = [];
  for (const { key, score } of reciprocalRankFusion([keywordHits.map(keyOf), vectorHits.map(keyOf)]).slice(0, Math.max(limit * 2, limit))) {
    const hit = hits.get(key);
    if (!hit) continue;
    let body: string;
    try {
      body = crypto.decrypt(hit.textCipher, {
        documentId: hit.documentId, jobId: hit.jobId, blockIndex: hit.blockIndex, chunkIndex: hit.chunkIndex,
      });
    } catch { continue; }
    candidates.push({
      chunk: { documentId: hit.documentId, filename: hit.filename, blockIndex: hit.blockIndex,
        locatorType: hit.locatorType, locatorLabel: hit.locatorLabel, chunkIndex: hit.chunkIndex, score, text: body },
      rerank: score + RERANK_WEIGHT * coverage(query, body),
    });
  }
  return candidates
    .sort((left, right) => right.rerank - left.rerank
      || left.chunk.documentId.localeCompare(right.chunk.documentId) || left.chunk.chunkIndex - right.chunk.chunkIndex)
    .slice(0, limit)
    .map((entry) => entry.chunk);
}
