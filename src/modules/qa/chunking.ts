// 页内分块：按空行段落聚合，超长段落再硬切，相邻块带少量重叠，避免跨句截断关键词。
export const CHUNK_MAX_CHARS = 400;
export const CHUNK_OVERLAP_CHARS = 60;
export const CHUNK_MAX_COUNT = 4096;

export type ChunkTextOptions = { maxChars?: number; overlapChars?: number };
export type BlockText = { blockIndex: number; text: string };
export type TextChunk = { blockIndex: number; chunkIndex: number; text: string };

const points = (text: string) => [...text];

function paragraphs(text: string) {
  return text.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n+/)
    .map((part) => part.trim()).filter((part) => part.length > 0);
}

function slice(text: string, size: number) {
  const all = points(text);
  const pieces: string[] = [];
  for (let index = 0; index < all.length; index += size) pieces.push(all.slice(index, index + size).join(""));
  return pieces;
}

export function chunkPage(text: string, options: ChunkTextOptions = {}): string[] {
  const maxChars = Math.max(2, options.maxChars ?? CHUNK_MAX_CHARS);
  const overlap = Math.min(Math.max(0, options.overlapChars ?? CHUNK_OVERLAP_CHARS), maxChars - 1);
  // 超长段落先切成「可容纳重叠前缀」的小片，保证 seed + 分隔符 + 小片不超上限。
  const unitSize = Math.max(1, overlap > 0 ? maxChars - overlap - 1 : maxChars);
  const units = paragraphs(text).flatMap((part) => (points(part).length > maxChars ? slice(part, unitSize) : [part]));
  const chunks: string[] = [];
  let current = "";
  for (const unit of units) {
    if (current && points(current).length + 1 + points(unit).length > maxChars) {
      chunks.push(current);
      const tail = overlap ? points(current).slice(-overlap).join("") : "";
      current = tail && points(tail).length + 1 + points(unit).length <= maxChars ? `${tail}\n${unit}` : unit;
      continue;
    }
    current = current ? `${current}\n${unit}` : unit;
  }
  if (current) chunks.push(current);
  return chunks;
}

export function chunkBlocks(blocks: BlockText[], options: ChunkTextOptions = {}): TextChunk[] {
  const chunks: TextChunk[] = [];
  for (const block of blocks) {
    for (const text of chunkPage(block.text, options)) {
      chunks.push({ blockIndex: block.blockIndex, chunkIndex: chunks.length, text });
    }
  }
  return chunks;
}
