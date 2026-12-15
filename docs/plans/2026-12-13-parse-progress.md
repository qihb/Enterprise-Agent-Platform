# 资料库：解析进度可视化 · 落地计划

> 历史交付记录。当前页面、轮询与入队流程见[页面交互与数据流](../architecture/project-architecture.md)。

**一句话**：解析进行中时，列表与预览弹窗都能看到「已解析 N/M 页」和进度条，而不是只显示一个「解析中」。

**痛点**：现在只有离散状态（等待/解析中/完成），长文档解析时用户不知道卡住了还是在推进。

**技术栈 / 约束**：Next.js App Router + TypeScript + PostgreSQL。解析在**独立子进程**（`runner.mjs`）里跑，双向只通过 stdio 通信；子进程不接触数据库或密钥，进度必须经父进程（`runner.ts` → `worker-task.ts`）落库。数据以数据库为准，新增列走编号迁移，执行迁移仍需用户以 `ALLOW_DATABASE_MIGRATION=yes` 运行。

**关键决策**（已确认）：
- 进度以**页**为单位：`已解析页数 / 总页数`（总页数在 PDF 加载后即知）。
- 展示位置：**列表「解析」列 + 预览弹窗**都显示；形态为**页数 + 进度条**。
- 数据落地：**新增迁移 005** 给解析任务加进度列。
- 进度上报通道：子进程把进度以 NDJSON 写 **stderr**，stdout 仍只输出最终结果 JSON（不改现有结果协议与大小校验）。

**涉及文件**：
- 新增 `src/db/migrations/005_parse_progress.sql` — 加 `total_pages` / `progress_pages` 列与 GRANT。
- `src/adapters/parsing/pdfjs.mjs`、`pdfjs.d.mts` — `extractPdf` 支持 `onProgress`。
- `src/modules/parsing/runner.mjs` — 按页把进度写 stderr。
- `src/modules/parsing/runner.ts` — stderr 改为 pipe，逐行解析并节流回调 `onProgress`。
- `src/modules/parsing/worker-task.ts` — 把进度节流落库。
- `src/db/parsing-repository.ts` — `fields` 带进度列；`claim`/`enqueue`/`publish`/`fail` 收尾；新增 `progress()`。
- `src/db/repository.ts` — `list()` 带进度列；`markDeleted` 对 parse_jobs 清进度。
- `src/modules/parsing/types.ts` — `ParseJob` 增加 `progressPages` / `totalPages`。
- `src/modules/documents/types.ts` — `DocumentView` 增加 `parseProgress` / `parseTotal`。
- `src/views/documents/workspace.tsx` — 列表「解析」列显示进度条与页数。
- `src/views/documents/preview.tsx` — 预览弹窗显示进度条与页数。
- `src/app/globals.css` — 进度条样式。
- 测试：`pdfjs.test.ts`、`worker.test.ts`、`parsing/service.test.ts`、`documents/service.test.ts`、`schema.test.ts`、`parsing.integration.test.ts`（如断言）。

**执行约定**：本文件仅为计划；由用户指定步骤后再执行，每完成一步勾选 `- [ ]`。

---

## 阶段 0 · 数据层加进度列
- [x] 0.1 新增 `005_parse_progress.sql`：`total_pages`、`progress_pages`（`DEFAULT 0`，`CHECK BETWEEN 0 AND 200`，且 `progress_pages <= total_pages`）；GRANT UPDATE 追加两列。
- [x] 0.2 仓储 `fields` 带 `totalPages`/`progressPages`；`claim`/`enqueue` 归零；`publish` 置 `progress_pages = total_pages = page_count`；`fail` 归零；新增 `progress(claim, pages, total)`（限 `status='running'` 且 `execution_token` 匹配，含边界 clamp）。
- [x] 0.3 `repository.ts` 的 `list()` 补 `j.progress_pages`/`j.total_pages` 两列；`markDeleted` 清进度；`ParseJob`、`DocumentView` 加字段并做缺省映射。

## 阶段 1 · 解析子进程上报进度
- [x] 1.1 `extractPdf` 每页提取后回调 `onProgress({ pageNumber, totalPages })`（起点先报 `pageNumber:0` 给出总页数），并更新 `pdfjs.d.mts` 签名。
- [x] 1.2 `runner.mjs` 将进度按 `{"page":n,"total":m}` 逐行写 stderr；最终结果仍在 stdout。
- [x] 1.3 `runner.ts` 的 stdio 将 stderr 由 `ignore` 改为 `pipe`，按行解析（含 buffer 半行拼接、坏行忽略）回调 `onProgress`。
- [x] 1.4 `worker-task.ts` 传入 `onProgress` → `repository.progress(...)` 节流落库（起点 0 与终点必写，中途 ≥1s 一次）。

## 阶段 2 · 接口与视图带上进度
- [x] 2.1 `/api/documents`（列表）返回 `parseProgress`/`parseTotal`；`/api/documents/[id]/parse`（状态）已随 `ParseJob` 返回进度，无需改路由。
- [x] 2.2 预览弹窗的轮询去重逻辑确认进度变化会刷新（`updatedAt` 变化即可）。

## 阶段 3 · UI 展示
- [x] 3.1 列表「解析」列：解析中渲染「解析中 · N/M 页」+ 细进度条；其余状态沿用现有徽章。
- [x] 3.2 预览弹窗：工具栏状态旁显示页数，工作提示区加进度条（`value=progressPages max=totalPages`）。
- [x] 3.3 `globals.css` 加进度条样式，风格与现有徽章一致。

## 阶段 4 · 验证
- [x] 4.1 `pnpm lint` / `pnpm typecheck` / 相关单测通过（174 passed / 69 skipped）。
- [ ] 4.2 端到端手测：上传大 PDF → 列表与预览看到页数推进 → 完成后进度满格并可提问。

---

## 当前状态
- 阶段 0–3 与 4.1 已完成并验证通过；剩余 4.2 端到端手测待用户在有 worker 的环境执行。
- 迁移 005 已应用到开发库 `eap_v1_local`（`eap_v1_migrator`，`ALLOW_DATABASE_MIGRATION=yes`），已核实 `total_pages` / `progress_pages` 两列存在。
