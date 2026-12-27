import { LEGACY_LOCAL_ACTOR, type DocumentAccessScope } from "../../db/authz";
import type { PgParsing } from "../../db/parsing-repository";
import { DocumentError, UUID } from "../documents/errors";
import { PageCrypto } from "./crypto";
import { MAX_BLOCKS, type BlockView } from "./types";

export class ParsingService {
  constructor(
    private readonly repository: Pick<PgParsing, "enqueue" | "status" | "block">,
    private readonly crypto: PageCrypto,
    private readonly actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR,
  ) {}

  async enqueue(id: string) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    return this.repository.enqueue(id, this.actor);
  }

  async status(id: string) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    return this.repository.status(id, this.actor);
  }

  async block(id: string, blockIndex: number): Promise<BlockView> {
    if (!UUID.test(id) || !Number.isInteger(blockIndex) || blockIndex < 1 || blockIndex > MAX_BLOCKS) throw new DocumentError("not_found");
    const block = await this.repository.block(id, blockIndex, this.actor);
    // 密文 AAD 数值口径不变：blockIndex 与原先的页号同值，存量 PDF 密文继续可解密。
    const text = this.crypto.decrypt(block.textCiphertext, { documentId: id, jobId: block.jobId, blockIndex });
    const current = await this.repository.status(id, this.actor);
    if (!current || current.id !== block.jobId) throw new DocumentError("not_found");
    return {
      jobId: block.jobId, blockIndex, locatorType: block.locatorType, locatorLabel: block.locatorLabel,
      text, textLength: block.textLength, extractionStatus: block.extractionStatus,
    };
  }
}
