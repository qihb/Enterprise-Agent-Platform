# 示例：PDF 逐页解析、加密落库与对照预览 · 落地计划

> 说明：这是本项目已完成的一个真实功能的计划写法范例，用于对齐结构与颗粒度。事实来自仓库 `README.md` 与 `docs/`，非编造。

**一句话**：上传 PDF 后，你能点「解析与预览」再手动「开始解析」，逐页看到纯文本与原始版式对照，解析结果能存住不丢。

---

## 1. 需求描述
让上传的 PDF 能被读懂：把每一页的文字提取出来，前端能看到文字和原版式对照。

## 2. 现状
目前只能上传、列表、下载、删除，PDF 存下来但读不出内容。

## 3. 改动方式
- [x] 在现有功能上修改：资料预览页新增「解析与预览」入口。
- [x] 开发新功能：逐页解析、加密落库、后台任务。

## 4. 后端设计

### 4.1 表结构和字段改动
- 新增表 `eap.document_parse_jobs`：解析任务（状态、租约、页数）。
- 新增表 `eap.document_pages`：逐页正文密文与文本长度。
- 修改：无。迁移文件 `002_document_parsing.sql`。

### 4.2 逻辑流程
1. 点击「开始解析」→ 生成解析任务入队。
2. 后台 worker 领取任务 → PDF.js 提取每页文字。
3. 每页正文加密后入库 → 任务标记成功。
4. 前端按页请求 → 服务端校验权限后解密返回。

### 4.3 接口设计
- 新增接口：`POST /api/documents/[id]/parse` —— 创建或重试解析任务。
- 新增接口：`GET /api/documents/[id]/pages/[page]` —— 取单页解密正文。
- 修改接口：无。

## 5. 前端设计

### 5.1 页面样式与交互
预览页左栏纯文本、右栏原 PDF（本地 PDF.js canvas 保留版式），桌面双栏、手机切换，可切页，空页标注「未提取到文本」。

### 5.2 是否新增页面
- [ ] 新增页面：无。
- [x] 在原页面修改：`src/views/documents/preview.tsx`。

## 6. 执行清单（勾选用）
- [x] 0.1 建表与迁移（`002_document_parsing.sql`）。
- [x] 1.1 持久化任务队列 + 后台 worker。
- [x] 1.2 文字层提取与逐页 AES-256-GCM 加密落库。
- [x] 2.1 预览页纯文本 + 原 PDF 对照。
- [x] 2.2 端到端验证与旧功能回归。

---

## 涉及文件（预计）
- 迁移：`src/db/migrations/002_document_parsing.sql`
- 模块：`src/modules/parsing/{types,service,worker,runner,crypto,http}.ts` 及测试
- 适配：`src/adapters/parsing/pdfjs.mjs`、`src/adapters/storage/local.ts`
- 接口：`src/app/api/documents/[id]/parse/route.ts`、`src/app/api/documents/[id]/pages/[page]/route.ts`
- 前端：`src/views/documents/preview.tsx`

## 关键待授权点
- 安装 `pdfjs-dist`（Apache-2.0）。
- 将 `002` 迁移应用到测试库 `eap_v1_test` 与开发库 `eap_v1_local`。

## 约束（不变）
- 复用本机 PostgreSQL 与既有迁移；Next.js App Router；`pg` 参数化 SQL。
- 原始文件、密钥、令牌不进 Git、普通日志或审计日志；正文加密存储。

## 已确认决策
1. 解析按需手动触发，不做自动解析。
2. 后台任务持久化、可重试、串行领取。
3. 正文逐页加密落库，前端只按纯文本展示。

## 执行约定
本文件仅为计划；由用户指定步骤后再执行，每步先失败测试、最小实现、通过后勾选 `- [ ]`。不提交 Git、不改全局数据库认证。

## 当前状态
- 已完成并验证（123 项测试、类型检查、零警告 lint、生产构建通过）；待用户验收。
