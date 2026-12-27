import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LocalStorage } from "../adapters/storage/local";
import { MockIdentityProvider, mockUserKey, resetMockOrg, updateMockOrgMember } from "../modules/auth/mock-provider";
import { PgAuth } from "../modules/auth/repository";
import { AuthService } from "../modules/auth/service";
import type { ActorContext } from "../modules/auth/types";
import { DocumentService } from "../modules/documents/service";
import { ChunkCrypto } from "../modules/qa/crypto";
import { databaseUrl } from "./config";
import { PgParsing } from "./parsing-repository";
import { PgQa } from "./qa-repository";
import { PgDocuments, type SqlPool } from "./repository";

const migrationUrl = process.env.EAP_TEST_MIGRATION_URL;
const appUrl = process.env.EAP_TEST_APP_URL;

type TestPool = SqlPool & {
  query<T = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
  end(): Promise<void>;
};

function testPdf(marker = "v1") {
  let text = `%PDF-1.7\n% ${marker}\n`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
  ];
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text));
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(text);
  text += "xref\n0 4\n0000000000 65535 f \n";
  text += offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(`${text}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

describe.skipIf(!migrationUrl || !appUrl)("阶段 1 真实 PostgreSQL 多角色授权与防泄漏集成测试", () => {
  let adminPool: TestPool;
  let appPool: TestPool;
  let directory: string;
  let storage: LocalStorage;
  let auth: AuthService;
  const encryptionKey = randomBytes(32).toString("hex");
  const createdDocIds: string[] = [];

  beforeAll(async () => {
    for (const url of [migrationUrl!, appUrl!]) {
      if (new URL(databaseUrl(url)).pathname !== "/eap_v1_test") throw new Error("仅允许专用测试库");
    }
    const { Pool } = createRequire(import.meta.url)("pg");
    adminPool = new Pool({ connectionString: migrationUrl, max: 1 }) as TestPool;
    appPool = new Pool({ connectionString: appUrl, max: 3 }) as TestPool;
    directory = await mkdtemp(join(tmpdir(), "eap-stage1-"));
    storage = new LocalStorage(directory, encryptionKey);
  });

  beforeEach(async () => {
    resetMockOrg();
    await adminPool.query("DELETE FROM eap.auth_sessions");
    await adminPool.query("DELETE FROM eap.user_platform_roles");
    await adminPool.query("DELETE FROM eap.upload_permissions");
    auth = new AuthService(new MockIdentityProvider(), new PgAuth(appPool), {
      orgRefreshSeconds: 300,
      sessionTtlSeconds: 3600,
    });
  });

  afterEach(async () => {
    if (createdDocIds.length) {
      await adminPool.query("DELETE FROM eap.document_chunks WHERE document_id = ANY($1::uuid[])", [createdDocIds]);
      await adminPool.query("DELETE FROM eap.document_blocks WHERE document_id = ANY($1::uuid[])", [createdDocIds]);
      await adminPool.query("DELETE FROM eap.document_parse_jobs WHERE document_id = ANY($1::uuid[])", [createdDocIds]);
      await adminPool.query("DELETE FROM eap.audit_events WHERE document_id = ANY($1::uuid[])", [createdDocIds]);
      await adminPool.query("DELETE FROM eap.document_acl WHERE document_id = ANY($1::uuid[])", [createdDocIds]);
      await adminPool.query("DELETE FROM eap.documents WHERE id = ANY($1::uuid[])", [createdDocIds]);
      createdDocIds.length = 0;
    }
    await adminPool.query("DELETE FROM eap.auth_sessions");
    await adminPool.query("DELETE FROM eap.user_platform_roles");
    await adminPool.query("DELETE FROM eap.upload_permissions");
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
    await appPool?.end();
    await adminPool?.end();
  });

  function docsFor(actor: ActorContext) {
    return new DocumentService(new PgDocuments(appPool), storage, actor);
  }

  function qaFor(actor: ActorContext) {
    return new PgQa(appPool, {
      userKey: actor.userKey,
      departmentIds: actor.departmentIds,
      managedDepartmentIds: actor.managedDepartmentIds,
    });
  }

  function parsingFor() {
    return new PgParsing(appPool);
  }

  it("完整验证：上传可配置+部门下放、私有件部门管理员不可见、发布后同事只读、部门管理员管下属已发布件、调岗停用与撤权即时失效", async () => {
    const adminLogin = await auth.loginWithMock("admin");
    const mgrLogin = await auth.loginWithMock("mgr-rd");
    const empALogin = await auth.loginWithMock("emp-a");
    const empBLogin = await auth.loginWithMock("emp-b");
    const empCLogin = await auth.loginWithMock("emp-c");

    // 1. 未配置上传权限的 B 不能上传（返回 upload_forbidden）
    await expect(docsFor(empBLogin.actor).upload("b-denied.pdf", "pdf", new Response(testPdf("b0")).body))
      .rejects.toMatchObject({ code: "upload_forbidden" });

    // 2. 平台管理员将「可分配下属上传权限」下放给研发部管理员 M，M 给子部门前端组 B 开通上传权限，但无权给财务部 C 开通
    await auth.setDeptAdmin(adminLogin.actor, mockUserKey("mgr-rd"), {
      departmentId: "dept-rd", enabled: true, canDelegateUpload: true,
    });
    const mgrRefreshed = await auth.verifyToken(mgrLogin.token);
    await auth.setUploadPermission(mgrRefreshed, mockUserKey("emp-b"), true);
    await expect(auth.setUploadPermission(mgrRefreshed, mockUserKey("emp-c"), true))
      .rejects.toMatchObject({ code: "permission_denied" });

    // 3. A 上传私有资料：仅 A 可见；部门管理员 M、同部门 B、外部门 C 均不可见（404）
    const uploadedA = await docsFor(empALogin.actor).upload("研发制度.pdf", "pdf", new Response(testPdf("rd-doc")).body);
    createdDocIds.push(uploadedA.document.id);
    const docAId = uploadedA.document.id;
    expect(uploadedA.document.shareScope).toBe("private");
    await expect(docsFor(mgrRefreshed).file(docAId)).rejects.toMatchObject({ code: "not_found" });
    await expect(docsFor(empBLogin.actor).file(docAId)).rejects.toMatchObject({ code: "not_found" });
    await expect(docsFor(empCLogin.actor).file(docAId)).rejects.toMatchObject({ code: "not_found" });

    // 写入索引分块用于验证检索防泄漏
    const jobId = randomUUID();
    await adminPool.query("INSERT INTO eap.document_parse_jobs (id,document_id,parser_version) VALUES ($1,$2,'test')", [jobId, docAId]);
    await adminPool.query(`INSERT INTO eap.document_blocks
      (document_id,job_id,block_index,locator_type,locator_label,text_ciphertext,text_length,extraction_status)
      VALUES ($1,$2,1,'page',NULL,$3,1,'text')`, [docAId, jobId, randomBytes(32)]);
    const chunkCrypto = new ChunkCrypto(encryptionKey);
    await new PgQa(appPool).replaceChunks({
      documentId: docAId,
      jobId,
      chunks: [{ blockIndex: 1, chunkIndex: 0, text: "报销材料齐全后三个工作日内批完", embedding: null }],
      embeddingModel: null,
      embeddingVersion: null,
    }, chunkCrypto);
    expect(await qaFor(empBLogin.actor).keywordHits({ query: "报销", limit: 5 })).toHaveLength(0);

    // 4. A 显式发布给研发部 dept-rd：同部门含子部门 B 可读/可下载/可检索但不可改删；部门管理员 M 可管理；外部门 C 仍 404 且搜不到
    const published = await docsFor(empALogin.actor).publish(docAId, { departmentId: "dept-rd" });
    expect(published.document).toMatchObject({ shareScope: "department", departmentId: "dept-rd" });

    const empBRefreshed = await auth.verifyToken(empBLogin.token);
    expect((await docsFor(empBRefreshed).file(docAId)).filename).toBe("研发制度.pdf");
    expect(await qaFor(empBRefreshed).canRead(docAId)).toBe(true);
    expect(await qaFor(empBRefreshed).keywordHits({ query: "报销", limit: 5 })).toHaveLength(1);
    await expect(docsFor(empBRefreshed).remove(docAId)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(docsFor(empBRefreshed).setType(docAId, "制度")).rejects.toMatchObject({ code: "permission_denied" });
    await expect(parsingFor().enqueue(docAId, {
      userKey: empBRefreshed.userKey,
      departmentIds: empBRefreshed.departmentIds,
      managedDepartmentIds: empBRefreshed.managedDepartmentIds,
    })).rejects.toMatchObject({ code: "permission_denied" });

    // 外部门 C 依然完全隔离
    await expect(docsFor(empCLogin.actor).file(docAId)).rejects.toMatchObject({ code: "not_found" });
    expect(await qaFor(empCLogin.actor).keywordHits({ query: "报销", limit: 5 })).toHaveLength(0);

    // 部门管理员 M 可管理下属 A 已发布给研发部的资料（例如改类型）
    const typedByMgr = await docsFor(mgrRefreshed).setType(docAId, "制度");
    expect(typedByMgr.document.documentType).toBe("制度");

    // 5. 子部门下属 B 获得上传权后上传并发布给前端组 dept-rd-fe：研发部管理员 M（上级部门管理员）可见并可管理
    const uploadedB = await docsFor(empBRefreshed).upload("前端规范.pdf", "pdf", new Response(testPdf("fe-doc")).body);
    createdDocIds.push(uploadedB.document.id);
    await expect(docsFor(mgrRefreshed).file(uploadedB.document.id)).rejects.toMatchObject({ code: "not_found" });
    await docsFor(empBRefreshed).publish(uploadedB.document.id, { departmentId: "dept-rd-fe" });
    expect((await docsFor(mgrRefreshed).setType(uploadedB.document.id, "手册")).document.documentType).toBe("手册");

    // 6. 模拟 B 调岗到财务部 dept-fin：旧部门研发部的资料立即可见性清零
    updateMockOrgMember(mockUserKey("emp-b"), { primaryDepartmentId: "dept-fin" });
    const empBTransferred = await auth.verifyToken(empBLogin.token);
    await expect(docsFor(empBTransferred).file(docAId)).rejects.toMatchObject({ code: "not_found" });
    expect(await qaFor(empBTransferred).canRead(docAId)).toBe(false);
    expect(await qaFor(empBTransferred).keywordHits({ query: "报销", limit: 5 })).toHaveLength(0);

    // 7. 模拟 A 离职停用：A 会话立刻失效，但 A 已发布给部门的资料仍由部门管理员 M 接管并可撤权
    updateMockOrgMember(mockUserKey("emp-a"), { status: "inactive" });
    await expect(auth.verifyToken(empALogin.token)).rejects.toMatchObject({ code: "unauthorized" });
    const revokedByMgr = await docsFor(mgrRefreshed).revoke(docAId);
    expect(revokedByMgr.document.shareScope).toBe("private");
    await expect(docsFor(mgrRefreshed).file(docAId)).rejects.toMatchObject({ code: "not_found" });
  });
});
