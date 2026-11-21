import type { PgParsing } from "../../db/parsing-repository";
import { DocumentError, UUID } from "../documents/errors";
import { PageCrypto } from "./crypto";
import type { PageView } from "./types";

export class ParsingService {
  constructor(private readonly repository: Pick<PgParsing, "enqueue" | "status" | "page">, private readonly crypto: PageCrypto) {}
  async enqueue(id: string) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    return this.repository.enqueue(id);
  }
  async status(id: string) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    return this.repository.status(id);
  }
  async page(id: string, pageNumber: number): Promise<PageView> {
    if (!UUID.test(id) || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 200) throw new DocumentError("not_found");
    const page = await this.repository.page(id, pageNumber);
    const text = this.crypto.decrypt(page.textCiphertext, { documentId: id, jobId: page.jobId, pageNumber });
    const current = await this.repository.status(id);
    if (!current || current.id !== page.jobId) throw new DocumentError("not_found");
    return { jobId: page.jobId, pageNumber, text, textLength: page.textLength, extractionStatus: page.extractionStatus };
  }
}
