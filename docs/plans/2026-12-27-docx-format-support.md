# 阶段 2 · DOCX 资料格式接入 · 落地计划

**目标**：在现有 PDF 链路上接入 Word（DOCX），做到上传、解析、预览、引用、检索全通，且 PDF 无回归；把「页」抽象泛化为通用「块 + 定位符」，为后续 Markdown/纯文本、Excel 留出扩展位。

**技术栈 / 约束**：Node 24 + Next.js App Router + PostgreSQL 18 + pgvector；迁移显式授权（`ALLOW_DATABASE_MIGRATION=yes`，仅 `eap_v1_test` / `eap_v1_local`）；正文字段沿用 AES-256-GCM，密文 AAD 口径不变。

**已确认决策**
1. DOCX 文本提取引入 `mammoth`（直接产出标题/段落结构）。
2. 新增通用块表 `eap.document_blocks`，PDF 与 DOCX 统一为「块 + 通用定位符」，替换现行 `eap.document_pages`。
3. 新增依赖与迁移 015 均已授权（在测试库验证，不碰生产）。

---

## 1. 现状（PDF 硬编码点）

| 位置 | 现状 | 需改 |
| --- | --- | --- |
| `001_documents.sql` | `filename ~* '\.pdf$'`、`storage_key = id||'.pdf.enc'`、`source_type='pdf'` | 放开为多格式 |
| [http.ts](../../src/modules/documents/http.ts#L16-L33) | 只收 `.pdf` + `application/pdf`，只校验 `%PDF-` | 白名单 + 按格式校验魔数 |
| [local.ts](../../src/adapters/storage/local.ts#L27-L77) | 硬编码 `.pdf.enc`、`%PDF-` | 按格式生成存储键与魔数 |
| `document_pages` / `document_chunks.page_no` | 按「第 N 页」1..200 | 泛化为 `block_index` + `locator_*` |
| [worker-task.ts](../../src/modules/parsing/worker-task.ts#L50-L70) | 只跑 PDF 解析器 | 按 `source_type` 分流 |
| [preview.tsx](../../src/views/documents/preview.tsx) | 固定 PDF canvas + 「第 N 页」 | 按格式切换视图与文案 |

## 2. 后端设计

### 2.1 表结构（迁移 015）

- **新增 `eap.document_blocks`**（替代 `document_pages`）：`document_id, job_id, block_index(1..5000), locator_type('page'|'heading'|'paragraph'), locator_label(text, 可空), text_ciphertext, text_length, extraction_status`；PK `(document_id, block_index)`；只授予 `SELECT/INSERT/DELETE`。
- **`document_pages` → `document_blocks`**：迁移内 `INSERT ... SELECT` 拷贝存量（PDF 行落为 `locator_type='page'`、`locator_label=NULL`），拷贝后删除旧表；密文与 AAD 数值口径不变，存量可解密。
- **`document_chunks`**：`page_no` 重命名为 `block_index`（PDF 数值不变），`CHECK 1..5000`，同步改名索引 `document_chunks_page`。
- **`document_parse_jobs`**：`page_count/progress_pages` 上限由 200 提到 5000（块数），语义改为「块」。
- **`documents`**：`source_type` 放开 `('pdf','docx')`；`filename` 放开为 `.pdf|.docx`；`storage_key` 放开为 `id::text||'.'||格式||'.enc'`。
- **权限**：新表 `REVOKE ALL FROM PUBLIC`，仅 `eap_v1_app` 读写；沿用只追加、无 `UPDATE`。

**定位文案（应用层生成）**：`page`→「第 N 页」；`heading`→`locator_label`（标题文本）；`paragraph`→「第 N 段」。

### 2.2 解析与索引流程

1. **上传**：`uploadName` 按扩展名 + MIME 白名单（`.pdf`+`application/pdf`，`.docx`+OOXML MIME）；存储层按格式校验魔数（`%PDF-` 或 `PK\x03\x04`）并生成对应存储键。
2. **解析分流**：worker 读 `source_type`，PDF 走 `pdfjs`，DOCX 走 `mammoth`（独立子进程，保持「子进程只收字节、不碰凭据」）。
3. **DOCX 产出块**：`convertToHtml` + 默认样式映射，按标题分节成块：块 = 一个标题及其下属段落，`locator_type='heading'`、`locator_label=标题`；无标题段落到 `'paragraph'`。块数超上限报 `limit_exceeded`。
4. **发布**：`publish` 写 `document_blocks`（不再写 `document_pages`），状态判定与原逻辑一致。
5. **索引**：`chunkPages` 泛化为按块分块，`chunk.blockIndex = block.blockIndex`；`replaceChunks` 写 `block_index`。
6. **检索与引用**：召回 `JOIN document_blocks` 带出 `locator_type/locator_label`；`ChunkHit`/引用结构由 `pageNumber` 升级为 `{ blockIndex, locatorType, locatorLabel }`；作答与单文档引用据此生成定位。

### 2.3 接口

- 无新增顶层接口。单页读取由 `GET /api/documents/[id]/pages/[page]` 泛化为按块读取（路径与入参保持兼容或改 `/blocks/[index]`，二选一，见待授权点）。

## 3. 前端设计

- **上传区**：`accept` 增 `.docx`，文案改为「支持 PDF / DOCX」；`validateFile` 按扩展名 + MIME 放行。
- **列表**：文件名的格式徽章由固定 `PDF` 改为按 `source_type` 显示 `PDF` / `DOCX`；解析进度「页」文案在 DOCX 下改为「段/节」。
- **预览**：PDF 保留「原 PDF」canvas 页签；DOCX 隐藏 canvas 页签，只展示按块的可定位正文（首行标题高亮），跳转按块序号。
- **引用**：出处文案与跳转由「第 N 页」改为定位符驱动（页/标题/段）。

## 4. 执行清单

### 阶段 0 · 依赖与骨架
- [x] 0.1 安装 `mammoth`，记录用途与版本（锁定进 `pnpm-lock.yaml`）。
- [x] 0.2 新增 DOCX 解析适配器骨架与类型（`.mjs` + `.d.mts`）。

### 阶段 1 · 迁移 015（统一块表）
- [x] 1.1 写 `015_document_blocks.sql`：建块表、拷贝并删除 `document_pages`、改 `document_chunks`/`parse_jobs`/`documents` 约束、授权。
- [x] 1.2 在 `eap_v1_test` 应用并跑迁移/集成测试；`eap_v1_local` 于步骤指定后再应用。

### 阶段 2 · DOCX 解析
- [x] 2.1 mammoth 解析出带标题层级的块；带失败码（坏文件、非 docx、超块数）。
- [x] 2.2 上传校验与存储层放开多格式；单测覆盖魔数、扩展名、MIME 不匹配。

### 阶段 3 · 链路通用化
- [x] 3.1 worker 按 `source_type` 分流；`publish` 写块表。
- [x] 3.2 分块/索引/检索/引用由 `page` 升级为块 + 定位符；单测与集成覆盖。

### 阶段 4 · 前端
- [x] 4.1 上传 `accept`/校验、列表格式徽章与文案。
- [x] 4.2 预览按格式切换；引用按定位符跳转。

### 阶段 5 · 回归与文档
- [x] 5.1 全量 `test` / `typecheck` / `lint`；`eap_v1_test` 集成；PDF 无回归实测。
- [x] 5.2 同步 README、架构概览、演进计划、`document-chunking.md`（块表与定位符）。

## 5. 关键待授权点
- 单页读取接口是「保留 `/pages/[page]` 兼容」还是「改 `/blocks/[index]`」——建议前者。
- `document_pages` 拷贝后**删除**属破坏性迁移，需确认在开发库也执行（测试库已授权）。

## 6. 约束（不变）
- 审计不落正文、问题、答案；越权一律 `404`。
- 密文 AAD 口径不变：PDF 块序号与页号同值，存量密文继续可解密。
- 触发失败码沿用 `limit_exceeded` / `invalid_pdf`（DOCX 坏文件复用「无法读取」语义）。

## 7. 验收（对照路线图 2.1）
- DOCX 能定位标题/段落；上传白名单与实际类型校验生效。
- 下载哈希、权限、坏文件提示、引用均覆盖；原 PDF 全链路无回归。

## 当前状态
- 已按用户确认「全部落地」执行完毕，阶段 0–5 全部勾选。
- 迁移 `015` 已应用到 `eap_v1_test` 与 `eap_v1_local`（`eap.document_blocks` 建立、`eap.document_pages` 删除、`document_chunks.block_index` 就位，迁移数 15）。
- 全量验证：`typecheck` / `lint` 通过；带 `EAP_TEST_*` 的 `test` 为 344 passed / 5 skipped / 0 failed（含真实 PDF worker 子进程解析落库的 PDF 无回归用例）。
- 单页读取接口保留 `/api/documents/[id]/pages/[page]`（入参为块序号）。
- 未提交或推送 Git。
