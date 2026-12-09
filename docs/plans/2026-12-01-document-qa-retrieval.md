# 资料问答（检索增强）· 落地计划

**一句话**：上传的 PDF 解析之后，你能针对**单份资料**或**全部资料**提问，回答会标出「文件名 + 第几页」；问不到就明说「未找到」，绝不编造。

---

## 1. 需求描述

给已解析的文字型 PDF 加问答能力：针对单份资料或全部资料提问，回答带出处（文件名 + 页码），点页码能跳到原页；没有命中时明确回「未找到」，不编造。

## 2. 现状

目前只有上传、列表、下载、删除，以及手动逐页解析与正文预览（迁移 `002_document_parsing.sql` 已落库）。没有分块、向量、检索和问答。

## 3. 改动方式

- [x] 在现有功能上修改：解析成功后追加「分块 → 嵌入 → 落库」；资料预览页新增问答入口。
- [x] 开发新功能：小段存储表、检索与生成模块、问答接口、跨资料库问答入口。

## 4. 后端设计

### 4.1 表结构和字段改动

- 新增迁移 `003_document_qa.sql`，新增表 `eap.document_chunks`：`document_id`、`job_id`、`page_no`、`chunk_index`、`text_cipher bytea`、`search_text text`、`char_count`、`embedding vector(512)`、`embedding_model`、`embedding_version`、`created_at`。
- 约束与索引：唯一约束 `(document_id, chunk_index)`；HNSW（cosine）向量索引 + `pg_trgm` GIN 索引 + `(document_id, page_no)`；再给应用账号授予所需列级权限。
- 修改：无（不改动已有 `documents`、`document_pages` 及 `001` / `002` 迁移）。

### 4.2 逻辑流程

1. 解析成功后，后台把每页正文按段落切成小段（相邻段带一点重叠），每段加密落库。
2. 给每段生成「语义指纹」（embedding）并与小段一起入库；删除文档时联动清除对应小段。
3. 提问时，先按身份 + ACL 圈定「你有权看的资料」，再在候选集内做关键词（`pg_trgm`）+ 向量（pgvector）双路召回，用 RRF 融合排序。
4. 生成分级：L0 —— 高置信命中直接返回原文片段（不调 LLM）；L1 —— 需要理解归纳时才调可配置 LLM（OpenAI 兼容，本地/外部皆可）。

### 4.3 接口设计

- 新增接口：`POST /api/documents/[id]/query` —— 在单份资料内提问，返回带页码引用的答案。
- 新增接口：`POST /api/query` —— 跨资料库提问，与单文档接口共用同一套身份 + ACL 校验。
- 修改接口：无。单页正文解密沿用现有方式；即使 URL 带了文档 id，也要先确认当前身份对该文档可见，否则越权读密文。

## 5. 前端设计

### 5.1 页面样式与交互

资料预览页多出一个提问框，回答里带「文件名 + 第几页」，点页码跳到那页；没命中时显示「未找到」。另加一个跨资料库提问入口，答案横跨多份资料，同样带出处；沿用现有资料库样式，桌面双栏、手机堆叠。

### 5.2 是否新增页面

- [ ] 新增页面：无（跨库问答入口放在现有资料库视图内）。
- [x] 在原页面修改：`src/views/documents/preview.tsx`、`workspace.tsx`、`src/app/globals.css`。

## 6. 执行清单（勾选用）

### 阶段 0 · 数据模型与迁移
- [x] 0.1 `003_document_qa.sql`：建 `eap.document_chunks` 及索引、列级权限。已写入 `src/db/migrations/003_document_qa.sql`：11 列（含 `embedding vector(512)`）、主键 `(document_id, chunk_index)`、FK 到 `document_parse_jobs(id, document_id)`、HNSW(cosine) + `pg_trgm` GIN + `(document_id, page_no)` 三个索引，`REVOKE ALL FROM PUBLIC` 后授予 `eap_v1_app` `SELECT/INSERT/DELETE`（无 UPDATE）。
- [x] 0.2 迁移与约束测试（测试库先失败），再应用到测试库与开发库。先在 `src/db/schema.test.ts` 增 10 项断言并确认测试库失败；随后应用 003：测试库完整 133 项通过，开发库结构一致；`typecheck`、`lint` 通过。前置：`pgvector` 非 trusted，已由本机超级用户在两库 `public` schema 各启用一次（`CREATE EXTENSION vector`，授权后可回退）。

### 阶段 1 · 分块、嵌入与索引
- [x] 1.1 可配置 Embedding 提供方：默认本地 `bge-small-zh-v1.5`（512 维），可切 API。已新增 `src/adapters/embedding/{types,local,api}.ts` 与工厂 `src/modules/qa/embedding.ts`；`src/db/config.ts` 增加 `embeddingConfig`（`EMBEDDING_PROVIDER/MODEL/DIMENSIONS/HOST/CACHE_DIR/BASE_URL/API_KEY`，默认本地 `Xenova/bge-small-zh-v1.5`/512、仓库外缓存、`CLS` 池化归一化）。`local.ts` 惰性 `import("@huggingface/transformers")`，HTTP 进程不加载推理引擎；错误统一收敛为新增的 `embedding_failed(503)`。测试 30 项通过；经真实模型验证输出 `[2,512]` 且 L2 范数为 1。
- [x] 1.2 分块策略（按页内段落切分，带重叠）与正文加密落库（AAD 绑定文档/任务/页/块）。已新增 `src/modules/qa/chunking.ts`（`chunkPage`/`chunkPages`，默认上限 `CHUNK_MAX_CHARS=400`、重叠 `CHUNK_OVERLAP_CHARS=60`、上限 `CHUNK_MAX_COUNT=4096`；按空行段落聚合，超长段落先按 `maxChars-overlap-1` 硬切以容纳重叠；跨页分配全局连续 `chunkIndex`）与 `src/modules/qa/crypto.ts`（`ChunkCrypto`：HKDF 派生密钥，AAD = `JSON.stringify([2, documentId, jobId, pageNumber, chunkIndex])`，密文长度校验，失败抛 `storage_failed`）。数据层新增 `src/db/qa-repository.ts`（`PgQa.replaceChunks`：先按 `document_id` 整篇删除再逐块插入，向量以 `[...]` 文本传参）。测试：`chunking.test.ts` 6 项、`crypto.test.ts` 8 项、`qa.integration.test.ts` 集成（加密落库、明文不入库、可解密、无嵌入留空、整篇替换、缺 ACL 拒绝、结构非法拒绝、应用账号不可 UPDATE、删除联动清块）。
- [x] 1.3 后台解析成功后追加「分块 → 嵌入 → 落库」；删除文档时报废清除 chunks。已新增 `src/modules/qa/indexing.ts`（`indexDocument`：`chunkPages` → 按 `EMBEDDING_BATCH=32` 分批 `embedder.embed` → 写入 `sink.replaceChunks`；嵌入失败则整批置空 `null` 降级为纯关键词索引并 `console.error` 告警），测试 `indexing.test.ts` 4 项。`src/modules/parsing/worker-task.ts` 在 `repository.publish` 成功后调用 `indexDocument`，与解析解耦（索引失败仅降级、不把已完成任务改写为失败）。`src/db/repository.ts` 的 `markDeleted` 在删除 `document_pages` 后追加 `DELETE FROM eap.document_chunks`；`parsing.integration.test.ts` 清理顺序同步先删 chunks。

### 阶段 2 · 检索与生成
- [ ] 2.1 关键词路（pg_trgm）+ 向量路（pgvector），RRF 融合；先按身份 + ACL 圈定可见资料，再检索。
- [ ] 2.2 分级生成：L0 直接返回命中片段；L1 调可配置 LLM。
- [ ] 2.3 API：`/api/documents/[id]/query` 与 `/api/query`，复用身份 + ACL 校验，单页正文解密沿用现有方式。
- [ ] 2.4 脱敏审计事件（不含正文/密钥；片段明文可选）。

### 阶段 3 · 前端与验证
- [ ] 3.1 预览页问答入口 + 引用页码定位；跨资料库问答入口。
- [ ] 3.2 端到端验证：合成 PDF → 解析 → 提问 → 带引用答案；无命中返回「未找到」；桌面与手机布局。
- [ ] 3.3 回归旧功能（上传/解析/预览/删除）；更新 README、overview、roadmap。

---

## 涉及文件（预计）
- 迁移：`src/db/migrations/003_document_qa.sql`
- 数据层：`src/db/qa-repository.ts`、`src/db/schema.test.ts`、`src/db/qa.integration.test.ts`
- 模块：`src/modules/qa/{types,service,chunking,embedding,retrieval,answer,http}.ts` 及测试
- 适配：`src/adapters/embedding/{local.ts,api.ts}`（可配置）
- 后台：`src/modules/parsing/worker-task.ts`（解析成功后追加分块 + 嵌入）
- 接口：`src/app/api/documents/[id]/query/route.ts`、`src/app/api/query/route.ts`
- 前端：`src/views/documents/preview.tsx`、`workspace.tsx`、`src/app/globals.css`
- 配置：`.env.local` 新增可配置项；文档 `README.md`、`docs/architecture/overview.md`、`docs/plans/iteration-roadmap.md`

## 关键待授权点
- 新增依赖 `@huggingface/transformers`（本地跑 `bge-small-zh-v1.5`，Apache-2.0；首次需联网下载模型，可预置缓存支持离线）。若不想加依赖，可改为纯 API 嵌入，但需提供本地嵌入服务地址。
- 将 `003` 迁移应用到本机测试库 `eap_v1_test` 与开发库 `eap_v1_local`（沿用现有最小权限账号）。

## 约束（不变）
- 复用 PostgreSQL 18.6 + pgvector 0.8.7，不新增数据库；Next.js App Router；`pg` 参数化 SQL。
- 沿用服务端固定身份与显式 ACL；审计脱敏；默认不外发数据，LLM 与 Embedding 均走可配置 API。

## 已确认决策
1. Embedding：`bge-small-zh-v1.5`，512 维。
2. 检索：混合检索（向量 + 关键词）+ RRF 融合。
3. 关键词路：方案 A —— 新增明文 `search_text` 列 + `pg_trgm`（列级权限保护，不返回前端）。此为对上一轮「不对密文建明文检索索引」约定的**有意放宽**。
4. 生成：分级 —— L0 关键词/高置信命中直接返回原文片段（不调 LLM）；L1 需理解时调 LLM。
5. 范围：单文档 + 跨资料库。

## 执行约定
本文件仅为计划；由用户指定步骤后再执行，每步先失败测试、最小实现、通过后勾选 `- [ ]`。不提交 Git、不改全局数据库认证。

---

## 当前状态
- 用户已确认：本次从阶段 0 起、逐阶段交付；Embedding = 本地 `bge-small-zh-v1.5`（512）；关键词路 = 方案 A；生成 = 分级 + 可配置 API；范围 = 单文档 + 跨库。
- 阶段 0 已完成：`003_document_qa.sql` 已写入并应用到 `eap_v1_test` 与 `eap_v1_local`；表约束测试从失败转为通过，完整 133 项测试、`typecheck`、`lint` 通过。
- 阶段 1 已完成：1.1 可配置 Embedding（本地 `bge-small-zh-v1.5`/512 默认 + API，真实模型验证 `[2,512]`、范数 1）；1.2 分块 + 分块级加密 + `PgQa.replaceChunks` 落库；1.3 worker 解析成功后追加索引（失败降级为纯关键词、不污染任务状态）、删除联动清 chunks。新增依赖 `@huggingface/transformers`（4.3.2，Apache-2.0）；因 `huggingface.co` 被墙，`.env.local` 用 `EMBEDDING_HOST=https://hf-mirror.com`。全量 26 个测试文件、180 项测试通过，`typecheck`、`lint` 通过。
- 未提交 Git、未改动全局数据库认证。
- 下一步：等用户指定执行阶段 2（检索与生成）。
