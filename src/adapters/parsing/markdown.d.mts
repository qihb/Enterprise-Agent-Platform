import type { ExtractedBlock } from "../../modules/parsing/types";
export type ParseProgress = { pageNumber: number; totalPages: number };
export const PARSER_VERSION: string;
export function extractMarkdown(bytes: Uint8Array, options?: {
  maxBlocks?: number; maxTextBytes?: number; onProgress?: (progress: ParseProgress) => void;
}): Promise<ExtractedBlock[]>;
