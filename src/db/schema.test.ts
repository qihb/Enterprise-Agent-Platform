import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { databaseUrl } from "./config";
import type { SqlConnection } from "./repository";

const connectionString = process.env.EAP_TEST_MIGRATION_URL;
type TestPool = { connect(): Promise<SqlConnection>; end(): Promise<void> };
let pool: TestPool;
let client: SqlConnection;
let id: string;

describe.skipIf(!connectionString)("真实 PostgreSQL 表约束（事务回滚，不应用迁移）", () => {
  beforeEach(async () => {
    const url = new URL(databaseUrl(connectionString));
    if (url.pathname !== "/eap_v1_test") throw new Error("仅允许专用测试库");
    const { Pool } = createRequire(import.meta.url)("pg");
    pool = new Pool({ connectionString, max: 1 }) as TestPool;
    client = await pool.connect();
    await client.query("BEGIN");
    const existing = await client.query<{ schema: string | null }>("SELECT to_regnamespace('eap')::text AS schema");
    if (!existing.rows[0].schema) {
      await client.query(await readFile(new URL("./migrations/001_documents.sql", import.meta.url), "utf8"));
    }
    const parsing = await client.query<{ table: string | null }>("SELECT to_regclass('eap.document_parse_jobs')::text AS table");
    if (!parsing.rows[0].table) {
      await client.query(await readFile(new URL("./migrations/002_document_parsing.sql", import.meta.url), "utf8"));
    }
    const qa = await client.query<{ table: string | null }>("SELECT to_regclass('eap.document_chunks')::text AS table");
    if (!qa.rows[0].table) {
      await client.query(await readFile(new URL("./migrations/003_document_qa.sql", import.meta.url), "utf8"));
    }
    const audit = await client.query<{ present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_events_document_required'
        AND conrelid = 'eap.audit_events'::regclass) AS present`);
    if (!audit.rows[0].present) {
      await client.query(await readFile(new URL("./migrations/004_document_qa_audit.sql", import.meta.url), "utf8"));
    }
    const progress = await client.query<{ present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'eap' AND table_name = 'document_parse_jobs' AND column_name = 'progress_pages') AS present`);
    if (!progress.rows[0].present) {
      await client.query(await readFile(new URL("./migrations/005_parse_progress.sql", import.meta.url), "utf8"));
    }
    const sizeLimit = await client.query<{ present: boolean }>(
      `SELECT (pg_get_constraintdef(oid) LIKE '%104857600%') AS present
        FROM pg_constraint WHERE conname = 'documents_size_bytes_check'
          AND conrelid = 'eap.documents'::regclass`);
    if (sizeLimit.rows[0] && !sizeLimit.rows[0].present) {
      await client.query(await readFile(new URL("./migrations/006_document_size_limit.sql", import.meta.url), "utf8"));
    }
    const auth = await client.query<{ table: string | null }>("SELECT to_regclass('eap.auth_sessions')::text AS table");
    if (!auth.rows[0].table) {
      await client.query(await readFile(new URL("./migrations/011_identity_and_authz.sql", import.meta.url), "utf8"));
    }
    const externalAudit = await client.query<{ present: boolean }>(
      `SELECT (pg_get_constraintdef(oid) LIKE '%document.external_updated%') AS present
        FROM pg_constraint WHERE conname = 'audit_events_event_type_check'
          AND conrelid = 'eap.audit_events'::regclass`);
    if (externalAudit.rows[0] && !externalAudit.rows[0].present) {
      await client.query(await readFile(new URL("./migrations/012_audit_external_updated.sql", import.meta.url), "utf8"));
    }
    const chat = await client.query<{ table: string | null }>("SELECT to_regclass('eap.chat_messages')::text AS table");
    if (!chat.rows[0].table) {
      await client.query(await readFile(new URL("./migrations/013_chat_memory.sql", import.meta.url), "utf8"));
    }
    const sessions = await client.query<{ table: string | null }>("SELECT to_regclass('eap.chat_sessions')::text AS table");
    if (!sessions.rows[0].table) {
      await client.query(await readFile(new URL("./migrations/014_chat_sessions_and_summaries.sql", import.meta.url), "utf8"));
    }
    const blocks = await client.query<{ table: string | null }>("SELECT to_regclass('eap.document_blocks')::text AS table");
    if (!blocks.rows[0].table) {
      await client.query(await readFile(new URL("./migrations/015_document_blocks.sql", import.meta.url), "utf8"));
    }
    const formats = await client.query<{ present: boolean }>(
      `SELECT (pg_get_constraintdef(oid) LIKE '%xlsx%') AS present
        FROM pg_constraint WHERE conname = 'documents_source_type_check'
          AND conrelid = 'eap.documents'::regclass`);
    if (formats.rows[0] && !formats.rows[0].present) {
      await client.query(await readFile(new URL("./migrations/016_document_formats.sql", import.meta.url), "utf8"));
    }
    const business = await client.query<{ table: string | null }>("SELECT to_regclass('eap.business_mcp_services')::text AS table");
    if (!business.rows[0].table) {
      await client.query(await readFile(new URL("./migrations/017_business_mcp_services.sql", import.meta.url), "utf8"));
    }
    const credential = await client.query<{ present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'eap' AND table_name = 'business_mcp_services' AND column_name = 'credential_cipher') AS present`);
    if (business.rows[0].table && !credential.rows[0].present) {
      await client.query(await readFile(new URL("./migrations/018_business_mcp_credentials.sql", import.meta.url), "utf8"));
    }
    id = randomUUID();
    await client.query(`INSERT INTO eap.documents
      (id,owner_id,filename,storage_key,size_bytes,content_hash) VALUES ($1,'local-demo','test.pdf',$2,50,$3)`,
    [id, `${id}.pdf.enc`, "a".repeat(64)]);
  });
  afterEach(async () => {
    await client?.query("ROLLBACK");
    client?.release();
    await pool?.end();
  });

  it("保留既有表并新增身份会话、平台角色、上传许可与聊天记忆表", async () => {
    const { rows } = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'eap' ORDER BY tablename",
    );
    expect(rows.map((row) => row.tablename)).toEqual([
      "audit_events", "auth_sessions", "business_mcp_grants", "business_mcp_operations", "business_mcp_services",
      "chat_messages", "chat_sessions", "chat_summaries",
      "document_acl", "document_blocks", "document_chunks", "document_parse_jobs", "documents",
      "upload_permissions", "user_platform_roles",
    ]);
  });
  it("默认已保存、私有、未外发、无需清理，具有生命周期时间戳", async () => {
    const { rows } = await client.query("SELECT * FROM eap.documents WHERE id = $1", [id]);
    expect(rows[0]).toMatchObject({
      status: "stored", share_scope: "private", department_id: null,
      external_allowed: false, cleanup_pending: false, deleted_at: null,
    });
    expect(rows[0]).toHaveProperty("updated_at");
  });
  it.each([
    ["owner_id", " "], ["owner_id", " local-demo"], ["filename", "../bad.pdf"],
    ["filename", "bad.csv"], ["filename", "bad\n.pdf"], ["filename", ""],
    ["size_bytes", 4], ["size_bytes", 104857601], ["content_hash", "bad"],
    ["storage_key", `${randomUUID()}.pdf.enc`], ["classification", "public"],
    ["share_scope", "department"], ["status", "queued"], ["cleanup_pending", true],
  ])("拒绝非法 %s 字段：%s", async (field, value) => {
    await expect(client.query(`UPDATE eap.documents SET ${field} = $1 WHERE id = $2`, [value, id]))
      .rejects.toMatchObject({ code: "23514" });
  });
  it("资料格式白名单放开到 Markdown、纯文本与 Excel，块定位放开到行与工作表", async () => {
    const mdId = randomUUID();
    // 文本格式可小到 1 字节（如「# A」3 字节）；二进制格式仍须 ≥5 字节。
    await client.query(`INSERT INTO eap.documents (id,owner_id,filename,storage_key,size_bytes,content_hash)
      VALUES ($1,'local-demo','说明.md',$2,3,$3)`, [mdId, `${mdId}.md.enc`, "c".repeat(64)]);
    for (const [index, [name, type]] of ([["记录.txt", "txt"], ["台账.xlsx", "xlsx"]] as const).entries()) {
      const docId = randomUUID();
      await client.query(`INSERT INTO eap.documents (id,owner_id,filename,storage_key,size_bytes,content_hash)
        VALUES ($1,'local-demo',$2,$3,5,$4)`, [docId, name, `${docId}.${type}.enc`, String(index).repeat(64)]);
    }
    await client.query("SAVEPOINT bad_ext");
    const csvId = randomUUID();
    await expect(client.query(`INSERT INTO eap.documents (id,owner_id,filename,storage_key,size_bytes,content_hash)
      VALUES ($1,'local-demo','bad.csv',$2,5,$3)`, [csvId, `${csvId}.csv.enc`, "e".repeat(64)]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT bad_ext");

    const jobId = randomUUID();
    await client.query("INSERT INTO eap.document_parse_jobs (id,document_id,parser_version) VALUES ($1,$2,'test')", [jobId, mdId]);
    const insertBlock = `INSERT INTO eap.document_blocks
      (document_id,job_id,block_index,locator_type,locator_label,text_ciphertext,text_length,extraction_status)
      VALUES ($1,$2,$3,$4,$5,$6,5,'text')`;
    await client.query(insertBlock, [mdId, jobId, 1, "sheet", "Sheet1!A1:B2", Buffer.alloc(30)]);
    await client.query(insertBlock, [mdId, jobId, 2, "line", null, Buffer.alloc(30)]);
    // 行块无标签、标题/工作表块必须有标签，其余组合一律拒绝。
    await client.query("SAVEPOINT bad_label");
    await expect(client.query(insertBlock, [mdId, jobId, 3, "line", "第 3 行", Buffer.alloc(30)]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT bad_label");
    await client.query("SAVEPOINT missing_label");
    await expect(client.query(insertBlock, [mdId, jobId, 3, "heading", null, Buffer.alloc(30)]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT missing_label");
  });
  it("删除状态必须有删除时间", async () => {
    await expect(client.query("UPDATE eap.documents SET status = 'deleted' WHERE id = $1", [id]))
      .rejects.toMatchObject({ code: "23514" });
  });
  it("更新时间不能早于创建时间", async () => {
    await expect(client.query("UPDATE eap.documents SET updated_at = created_at - interval '1 second' WHERE id = $1", [id]))
      .rejects.toMatchObject({ code: "23514" });
  });
  it("有效内容按所属人去重，软删除后允许重传", async () => {
    const another = randomUUID();
    const insert = `INSERT INTO eap.documents
      (id,owner_id,filename,storage_key,size_bytes,content_hash) VALUES ($1,'local-demo','other.pdf',$2,50,$3)`;
    await client.query("SAVEPOINT duplicate");
    await expect(client.query(insert, [another, `${another}.pdf.enc`, "a".repeat(64)]))
      .rejects.toMatchObject({ code: "23505" });
    await client.query("ROLLBACK TO SAVEPOINT duplicate");
    await client.query("UPDATE eap.documents SET status = 'deleted', deleted_at = now(), updated_at = now() WHERE id = $1", [id]);
    await expect(client.query(insert, [another, `${another}.pdf.enc`, "a".repeat(64)])).resolves.toBeDefined();
  });
  it("每份文档同一生命周期事件只能记录一次", async () => {
    const insert = "INSERT INTO eap.audit_events (id,event_type,actor_id,document_id) VALUES ($1,'document.uploaded','local-demo',$2)";
    await client.query(insert, [randomUUID(), id]);
    await expect(client.query(insert, [randomUUID(), id])).rejects.toMatchObject({ code: "23505" });
  });
  it("问答事件可重复记录，且跨库事件允许没有关联文档", async () => {
    const insert = "INSERT INTO eap.audit_events (id,event_type,actor_id,document_id) VALUES ($1,'document.queried','local-demo',$2)";
    await client.query(insert, [randomUUID(), id]);
    await client.query(insert, [randomUUID(), id]);
    await expect(client.query(insert, [randomUUID(), null])).resolves.toBeDefined();
  });
  it("生命周期事件必须关联文档", async () => {
    await expect(client.query(
      "INSERT INTO eap.audit_events (id,event_type,actor_id,document_id) VALUES ($1,'document.deleted','local-demo',$2)",
      [randomUUID(), null])).rejects.toMatchObject({ code: "23514" });
  });
  it("拒绝未知的审计事件类型", async () => {
    await expect(client.query(
      "INSERT INTO eap.audit_events (id,event_type,actor_id,document_id) VALUES ($1,'document.shared','local-demo',$2)",
      [randomUUID(), id])).rejects.toMatchObject({ code: "23514" });
  });
  it("外发开关变更事件可重复记录，且必须关联文档", async () => {
    const insert = "INSERT INTO eap.audit_events (id,event_type,actor_id,document_id,metrics) VALUES ($1,'document.external_updated','local-demo',$2,$3)";
    await client.query(insert, [randomUUID(), id, JSON.stringify({ externalAllowed: true })]);
    await client.query(insert, [randomUUID(), id, JSON.stringify({ externalAllowed: false })]);
    await expect(client.query(insert, [randomUUID(), null, null])).rejects.toMatchObject({ code: "23514" });
  });
  it("应用角色只能改生命周期字段，不能改正文定位或审计", async () => {
    const { rows } = await client.query(`SELECT
      has_column_privilege('eap_v1_app','eap.documents','status','UPDATE') AS lifecycle,
      has_column_privilege('eap_v1_app','eap.documents','storage_key','UPDATE') AS storage,
      has_table_privilege('eap_v1_app','eap.audit_events','UPDATE,DELETE,TRUNCATE') AS audit,
      has_table_privilege('eap_v1_app','eap.audit_events','INSERT') AS append,
      has_schema_privilege('eap_v1_app','eap','CREATE') AS ddl`);
    expect(rows[0]).toEqual({ lifecycle: true, storage: false, audit: false, append: true, ddl: false });
  });
  it("问答分块表保存密文、检索文本与 512 维向量指纹", async () => {
    const { rows } = await client.query<{ column_name: string; data_type: string; udt_name: string }>(
      `SELECT column_name, data_type, udt_name FROM information_schema.columns
        WHERE table_schema = 'eap' AND table_name = 'document_chunks' ORDER BY ordinal_position`);
    expect(rows.map((row) => row.column_name)).toEqual([
      "document_id", "job_id", "block_index", "chunk_index", "text_cipher", "search_text", "char_count",
      "embedding", "embedding_model", "embedding_version", "created_at",
    ]);
    expect(rows.find((row) => row.column_name === "embedding")).toMatchObject({ udt_name: "vector" });
  });
  it("问答分块表具备向量 HNSW 与关键词 GIN 索引", async () => {
    const { rows } = await client.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE schemaname = 'eap' AND tablename = 'document_chunks'");
    const defs = rows.map((row) => row.indexdef).join("\n");
    expect(defs).toContain("hnsw");
    expect(defs).toContain("vector_cosine_ops");
    expect(defs).toContain("gin_trgm_ops");
  });
  it("问答分块必须关联同一文档的解析任务，块序号在文档内唯一", async () => {
    const jobId = randomUUID();
    await client.query("INSERT INTO eap.document_parse_jobs (id,document_id,parser_version) VALUES ($1,$2,'test')", [jobId, id]);
    const insert = `INSERT INTO eap.document_chunks
      (document_id,job_id,block_index,chunk_index,text_cipher,search_text,char_count)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`;
    await client.query(insert, [id, jobId, 1, 0, Buffer.alloc(30), "hello world", 11]);
    await client.query("SAVEPOINT duplicate");
    await expect(client.query(insert, [id, jobId, 1, 0, Buffer.alloc(30), "hello world", 11]))
      .rejects.toMatchObject({ code: "23505" });
    await client.query("ROLLBACK TO SAVEPOINT duplicate");
    const other = randomUUID();
    await client.query(`INSERT INTO eap.documents (id,owner_id,filename,storage_key,size_bytes,content_hash)
      VALUES ($1,'local-demo','other.pdf',$2,50,$3)`, [other, `${other}.pdf.enc`, "b".repeat(64)]);
    await client.query("SAVEPOINT mismatch");
    await expect(client.query(insert, [other, jobId, 1, 1, Buffer.alloc(30), "hello world", 11]))
      .rejects.toMatchObject({ code: "23503" });
    await client.query("ROLLBACK TO SAVEPOINT mismatch");
  });
  it.each([
    ["block_index", 0], ["block_index", 5001], ["chunk_index", -1],
    ["search_text", ""], ["char_count", 0],
  ])("拒绝非法分块 %s 字段：%s", async (field, value) => {
    const jobId = randomUUID();
    await client.query("INSERT INTO eap.document_parse_jobs (id,document_id,parser_version) VALUES ($1,$2,'test')", [jobId, id]);
    await client.query(`INSERT INTO eap.document_chunks
      (document_id,job_id,block_index,chunk_index,text_cipher,search_text,char_count)
      VALUES ($1,$2,1,0,$3,'hello',5)`, [id, jobId, Buffer.alloc(30)]);
    await expect(client.query(`UPDATE eap.document_chunks SET ${field} = $1 WHERE document_id = $2`, [value, id]))
      .rejects.toMatchObject({ code: "23514" });
  });
  it("拒绝过短的密文分块和不匹配维度的向量", async () => {
    const jobId = randomUUID();
    await client.query("INSERT INTO eap.document_parse_jobs (id,document_id,parser_version) VALUES ($1,$2,'test')", [jobId, id]);
    const insert = `INSERT INTO eap.document_chunks
      (document_id,job_id,block_index,chunk_index,text_cipher,search_text,char_count) VALUES ($1,$2,1,$3,$4,'hello',5)`;
    await client.query("SAVEPOINT short");
    await expect(client.query(insert, [id, jobId, 0, Buffer.alloc(2)])).rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT short");
    await client.query(insert, [id, jobId, 1, Buffer.alloc(30)]);
    await client.query("SAVEPOINT dimension");
    await expect(client.query(
      "UPDATE eap.document_chunks SET embedding = '[1,2,3]'::vector WHERE document_id = $1", [id]))
      .rejects.toMatchObject({ code: "22000" });
    await client.query("ROLLBACK TO SAVEPOINT dimension");
  });
  it("应用角色可读写分块，但不能更新、清空或改动结构", async () => {
    const { rows } = await client.query(`SELECT
      has_table_privilege('eap_v1_app','eap.document_chunks','SELECT') AS read,
      has_table_privilege('eap_v1_app','eap.document_chunks','INSERT') AS append,
      has_table_privilege('eap_v1_app','eap.document_chunks','DELETE') AS purge,
      has_table_privilege('eap_v1_app','eap.document_chunks','UPDATE') AS mutate,
      has_table_privilege('eap_v1_app','eap.document_chunks','TRUNCATE') AS wipe`);
    expect(rows[0]).toEqual({ read: true, append: true, purge: true, mutate: false, wipe: false });
  });
  it("平台角色表校验部门范围与下放权限边界，会话表不允许应用角色硬删除", async () => {
    await client.query("SAVEPOINT bad_role");
    await expect(client.query(`INSERT INTO eap.user_platform_roles
      (user_key,role,scope_department_id,can_delegate_upload,granted_by)
      VALUES ('mock:t:admin','platform_admin','',true,'system')`)).rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT bad_role");
    await client.query("SAVEPOINT bad_dept");
    await expect(client.query(`INSERT INTO eap.user_platform_roles
      (user_key,role,scope_department_id,can_delegate_upload,granted_by)
      VALUES ('mock:t:m','dept_admin','',true,'system')`)).rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT bad_dept");
    await expect(client.query(`INSERT INTO eap.user_platform_roles
      (user_key,role,scope_department_id,can_delegate_upload,granted_by)
      VALUES ('mock:t:m','dept_admin','dept-rd',true,'mock:t:admin')`)).resolves.toBeDefined();
    const { rows } = await client.query(`SELECT
      has_table_privilege('eap_v1_app','eap.auth_sessions','SELECT,INSERT,UPDATE') AS sess_rw,
      has_table_privilege('eap_v1_app','eap.auth_sessions','DELETE,TRUNCATE') AS sess_del,
      has_table_privilege('eap_v1_app','eap.upload_permissions','SELECT,INSERT,UPDATE') AS upload_rw,
      has_table_privilege('eap_v1_app','eap.user_platform_roles','SELECT,INSERT,UPDATE,DELETE') AS role_rw`);
    expect(rows[0]).toEqual({ sess_rw: true, sess_del: false, upload_rw: true, role_rw: true });
  });
  it("会话表可维护活跃时间与标题，消息与摘要严格只追加", async () => {
    const { rows } = await client.query(`SELECT
      has_table_privilege('eap_v1_app','eap.chat_sessions','SELECT,INSERT,UPDATE,DELETE') AS sess_rw,
      has_table_privilege('eap_v1_app','eap.chat_messages','SELECT,INSERT,DELETE') AS msg_append,
      has_table_privilege('eap_v1_app','eap.chat_messages','UPDATE') AS msg_mutate,
      has_table_privilege('eap_v1_app','eap.chat_summaries','SELECT,INSERT,DELETE') AS sum_append,
      has_table_privilege('eap_v1_app','eap.chat_summaries','UPDATE') AS sum_mutate`);
    expect(rows[0]).toEqual({ sess_rw: true, msg_append: true, msg_mutate: false, sum_append: true, sum_mutate: false });
  });
  it("消息与会话级联、正文密文与非空约束生效", async () => {
    const sessionId = randomUUID();
    await client.query("INSERT INTO eap.chat_sessions (id,user_key,title_cipher) VALUES ($1,'local-demo',$2)",
      [sessionId, Buffer.alloc(30)]);
    await client.query("SAVEPOINT blank_key");
    await expect(client.query("INSERT INTO eap.chat_sessions (id,user_key) VALUES ($1,'')", [randomUUID()]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT blank_key");
    // 新写入只写密文、content 留空。
    await client.query(`INSERT INTO eap.chat_messages
      (id,user_key,session_id,role,content_cipher) VALUES ($1,'local-demo',$2,'user',$3)`,
    [randomUUID(), sessionId, Buffer.alloc(30)]);
    // 正文与密文同时缺失被拒绝。
    await client.query("SAVEPOINT no_body");
    await expect(client.query(`INSERT INTO eap.chat_messages
      (id,user_key,session_id,role) VALUES ($1,'local-demo',$2,'user')`, [randomUUID(), sessionId]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT no_body");
    // 删除会话级联删除消息与摘要。
    await client.query("INSERT INTO eap.chat_summaries (id,user_key,session_id,through_message_id,summary_cipher,message_count) VALUES ($1,'local-demo',$2,$3,$4,3)",
      [randomUUID(), sessionId, randomUUID(), Buffer.alloc(30)]);
    await client.query("DELETE FROM eap.chat_sessions WHERE id = $1", [sessionId]);
    const left = await client.query<{ messages: string; summaries: string }>(
      `SELECT (SELECT count(*) FROM eap.chat_messages WHERE session_id = $1)::text AS messages,
        (SELECT count(*) FROM eap.chat_summaries WHERE session_id = $1)::text AS summaries`, [sessionId]);
    expect(left.rows[0]).toEqual({ messages: "0", summaries: "0" });
  });
  it("业务服务三张表默认停用、参数白名单自洽，且应用角色只拿必需读写", async () => {
    const serviceId = randomUUID();
    await client.query("INSERT INTO eap.business_mcp_services (id,name,endpoint,registered_by) VALUES ($1,'模拟 OA','http://127.0.0.1:3000/api/mock-oa','mock:t:admin')", [serviceId]);
    const { rows: defaults } = await client.query<{ status: string }>(
      "SELECT status FROM eap.business_mcp_services WHERE id = $1", [serviceId]);
    expect(defaults[0]?.status).toBe("disabled");

    // 只读硬约束：不允许登记非只读操作。
    await client.query("SAVEPOINT not_readonly");
    await expect(client.query(`INSERT INTO eap.business_mcp_operations
      (id,service_id,operation_name,read_only) VALUES ($1,$2,'oa_expense_submit',false)`, [randomUUID(), serviceId]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT not_readonly");

    // 必填参数必须是参数白名单子集。
    await client.query("SAVEPOINT bad_required");
    await expect(client.query(`INSERT INTO eap.business_mcp_operations
      (id,service_id,operation_name,allowed_parameters,required_parameters)
      VALUES ($1,$2,'oa_expense_query',ARRAY['expense_no'],ARRAY['expense_no','extra'])`, [randomUUID(), serviceId]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT bad_required");

    await expect(client.query(`INSERT INTO eap.business_mcp_operations
      (id,service_id,operation_name,allowed_parameters,required_parameters,display_fields)
      VALUES ($1,$2,'oa_expense_query',ARRAY['expense_no'],ARRAY['expense_no'],ARRAY['expense_no','status'])`,
    [randomUUID(), serviceId])).resolves.toBeDefined();

    const { rows: privileges } = await client.query<{
      services: boolean; operations: boolean; grants: boolean; services_delete: boolean;
    }>(`SELECT
      has_table_privilege('eap_v1_app','eap.business_mcp_services','SELECT,INSERT,UPDATE') AS services,
      has_table_privilege('eap_v1_app','eap.business_mcp_operations','SELECT,INSERT,UPDATE,DELETE') AS operations,
      has_table_privilege('eap_v1_app','eap.business_mcp_grants','SELECT,INSERT,UPDATE,DELETE') AS grants,
      has_table_privilege('eap_v1_app','eap.business_mcp_services','DELETE') AS services_delete`);
    expect(privileges[0]).toEqual({ services: true, operations: true, grants: true, services_delete: false });
  });
  it("业务服务凭证列可空且成对出现，长度越界一律拒绝", async () => {
    const { rows } = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'eap' AND table_name = 'business_mcp_services'
          AND column_name IN ('credential_cipher', 'credential_hint') ORDER BY column_name`);
    expect(rows.map((row) => row.column_name)).toEqual(["credential_cipher", "credential_hint"]);

    const serviceId = randomUUID();
    await client.query(`INSERT INTO eap.business_mcp_services (id,name,endpoint,registered_by)
      VALUES ($1,'Apifox 接口文档','https://api.apifox.com/mcp','mock:t:admin')`, [serviceId]);
    // 只写提示不写密文 → 成对约束拒绝。
    await client.query("SAVEPOINT credential_pair");
    await expect(client.query("UPDATE eap.business_mcp_services SET credential_hint = 'Bearer ****1234' WHERE id = $1", [serviceId]))
      .rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT credential_pair");
    // 密文过短 → 长度约束拒绝。
    await client.query("SAVEPOINT credential_short");
    await expect(client.query("UPDATE eap.business_mcp_services SET credential_cipher = $1, credential_hint = 'Bearer ****1234' WHERE id = $2",
      [Buffer.alloc(2), serviceId])).rejects.toMatchObject({ code: "23514" });
    await client.query("ROLLBACK TO SAVEPOINT credential_short");
    // 成对写入合法值通过。
    await expect(client.query("UPDATE eap.business_mcp_services SET credential_cipher = $1, credential_hint = 'Bearer ****1234' WHERE id = $2",
      [Buffer.alloc(40), serviceId])).resolves.toBeDefined();
  });
  it("业务查询审计事件不要求关联文档，未知事件类型仍被拒绝", async () => {
    await expect(client.query(
      "INSERT INTO eap.audit_events (id,event_type,actor_id,document_id,capability,metrics) VALUES ($1,'business.queried','mock:t:emp-a',NULL,'business.mock-oa', $2)",
      [randomUUID(), JSON.stringify({ toolCalls: 1 })])).resolves.toBeDefined();
    await expect(client.query(
      "INSERT INTO eap.audit_events (id,event_type,actor_id) VALUES ($1,'business.dropped','mock:t:emp-a')", [randomUUID()]))
      .rejects.toMatchObject({ code: "23514" });
  });
});
