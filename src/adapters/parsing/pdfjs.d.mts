import type { ExtractedPage } from "../../modules/parsing/types";
export const PARSER_VERSION: string;
export function extractPdf(bytes: Uint8Array, options?: { maxPages?: number; maxTextBytes?: number }): Promise<ExtractedPage[]>;
