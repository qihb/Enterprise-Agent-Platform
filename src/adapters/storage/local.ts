import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { DocumentError, MAX_UPLOAD_BYTES, UUID } from "../../modules/documents/errors";
import type { SourceType } from "../../modules/parsing/types";

export type SavedFile = {
  id: string;
  storageKey: string;
  contentHash: string;
  sizeBytes: number;
  sourceType: SourceType;
};

// 每种格式的魔数：与扩展名/MIME 之外的第三重校验，防止伪装文件落入解析流程。
const MAGIC: Record<SourceType, Buffer> = {
  pdf: Buffer.from("%PDF-", "ascii"),
  docx: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
};
const HEADER_BYTES = Math.max(...Object.values(MAGIC).map((magic) => magic.length));

export interface FileStorage {
  save(body: ReadableStream<Uint8Array> | null, sourceType: SourceType): Promise<SavedFile>;
  read(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

export class LocalStorage implements FileStorage {
  private readonly key: Buffer;
  constructor(private readonly directory: string, encryptionKey: string) {
    if (!/^[a-f0-9]{64}$/i.test(encryptionKey)) throw new DocumentError("not_configured");
    this.key = Buffer.from(encryptionKey, "hex");
  }

  private path(key: string) {
    const type = key.endsWith(".pdf.enc") ? "pdf" : key.endsWith(".docx.enc") ? "docx" : null;
    if (!type || !UUID.test(key.slice(0, -(type.length + 5)))) {
      throw new DocumentError("not_found");
    }
    return join(this.directory, key);
  }

  private async prepare() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const info = await lstat(this.directory);
    const inside = relative(await realpath(process.cwd()), await realpath(this.directory));
    // Refuse symlinks and shared writable directories instead of changing their permissions.
    if (info.isSymbolicLink() || !info.isDirectory() || (info.mode & 0o077) !== 0
      || inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) {
      throw new DocumentError("storage_failed");
    }
  }

  async save(body: ReadableStream<Uint8Array> | null, sourceType: SourceType, maxBytes = MAX_UPLOAD_BYTES): Promise<SavedFile> {
    if (!body) throw new DocumentError("invalid_pdf");
    const id = randomUUID();
    const storageKey = `${id}.${sourceType}.enc`;
    const temporary = join(this.directory, `${id}.tmp`);
    const magic = MAGIC[sourceType];
    const reader = body.getReader();
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await this.prepare();
      handle = await open(temporary, "wx", 0o600);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", this.key, iv);
      await handle.writeFile(Buffer.concat([iv, Buffer.alloc(16)]));
      const hash = createHash("sha256");
      let sizeBytes = 0;
      let header = Buffer.alloc(0);
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sizeBytes += value.byteLength;
        if (sizeBytes > maxBytes) throw new DocumentError("too_large");
        if (header.length < HEADER_BYTES) header = Buffer.concat([header, value]).subarray(0, HEADER_BYTES);
        hash.update(value);
        await handle.writeFile(cipher.update(value));
      }
      if (header.length < magic.length || !header.subarray(0, magic.length).equals(magic)) {
        throw new DocumentError("invalid_pdf");
      }
      await handle.writeFile(cipher.final());
      await handle.write(cipher.getAuthTag(), 0, 16, 12);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temporary, this.path(storageKey));
      return { id, storageKey, contentHash: hash.digest("hex"), sizeBytes, sourceType };
    } catch (error) {
      await reader.cancel().catch(() => {});
      await handle?.close().catch(() => {});
      await unlink(temporary).catch(() => {});
      throw error instanceof DocumentError ? error : new DocumentError("storage_failed");
    } finally {
      reader.releaseLock();
    }
  }

  async read(key: string) {
    const file = this.path(key);
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      await this.prepare();
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_UPLOAD_BYTES + 28 || info.size < 28) {
        throw new DocumentError("storage_failed");
      }
      const encrypted = await handle.readFile();
      const decipher = createDecipheriv("aes-256-gcm", this.key, encrypted.subarray(0, 12));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new DocumentError("not_found");
      throw new DocumentError("storage_failed");
    } finally {
      await handle?.close();
    }
  }

  async remove(key: string) {
    const file = this.path(key);
    try {
      await this.prepare();
      await unlink(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new DocumentError("storage_failed");
    }
  }
}
