import type { ExtractedBlock } from "../../modules/parsing/types";
export type ParseProgress = { pageNumber: number; totalPages: number };
export const PARSER_VERSION: string;
export function extractPdf(bytes: Uint8Array, options?: {
  maxPages?: number; maxTextBytes?: number; onProgress?: (progress: ParseProgress) => void;
}): Promise<ExtractedBlock[]>;
