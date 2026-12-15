# 解析失败原因带实际页数 · 落地计划

> 历史交付记录。现行解析上限、总页数字段与 API 见[系统架构](../architecture/overview.md)。

**目标**：`limit_exceeded`（超页数）失败时，列表与预览显示「共 213 页，超过 200 页上限」，而不是笼统的「超过解析限额：最多 200 页」，让用户一眼看懂并知道该拆分文件。

**技术栈 / 约束**：Next.js App Router + TypeScript + PostgreSQL。数据以数据库为准；实际页数必须落库，列表与预览才能读到，因此需要一条迁移**仅放宽 `total_pages` 上限**（200 页上限本身不变）。

**现状（已核实）**：
- 213 页 > 200 上限 → 子进程抛 `limit_exceeded`；`fail()` 把 `total_pages` 重置为 0，页数在此丢失。
- `document_parse_jobs.total_pages` 有 `CHECK (total_pages BETWEEN 0 AND 200)`，无法存 213；`progress_pages <= total_pages`（0 <= 213）不受影响。
- 列表 `DocumentView.parseTotal`（来自 `total_pages`）与预览 `ParseJob.totalPages` 已透出该列，查询与类型无需改动。

**涉及文件**：
- 新增 `src/db/migrations/007_parse_total_pages_bound.sql` — 放宽 `total_pages` 上限。
- `src/adapters/parsing/pdfjs.mjs` — 超页抛错带上 `pages: pdf.numPages`，并在 catch 中保留。
- `src/modules/parsing/runner.mjs` — 错误 JSON 附加 `pages`。
- `src/modules/parsing/runner.ts` — `fail()` 支持携带 `pages` 并透传。
- `src/modules/parsing/worker-task.ts` — 失败分支把 `pages` 交给 `repository.fail`。
- `src/db/parsing-repository.ts` — `fail(claim, code, pages)` 把页数写入 `total_pages`。
- `src/modules/parsing/labels.ts` — `parseErrorReason(code, pages)` 输出带页数文案。
- `src/views/documents/workspace.tsx` / `preview.tsx` — 调用处传入 `parseTotal` / `job.totalPages`。
- 测试：`src/views/documents/preview.test.tsx`（labels 断言），必要时 `workspace.test.tsx`。

**关键决策**：
- 实际页数**复用 `total_pages`**（建议）还是新增 `detected_pages` 列？建议复用：改动最小，失败时 `progress_pages=0`、`total_pages=实际页数`，语义仍是「这份文件的总页数」。
- 上限放宽到什么值？建议 0–100000，`fail()` 侧对越界/非法值回落到 0，避免写入违反约束。

**执行约定**：本文件仅为计划；由用户指定步骤后再执行，每完成一步勾选 `- [ ]`。

---

## 阶段 0 · 迁移
- [x] 0.1 新增 `007_parse_total_pages_bound.sql`：`total_pages` 上限放宽至 100000。
- [x] 0.2 在本机应用迁移（`eap_v1_migrator`，`ALLOW_DATABASE_MIGRATION=yes`），已应用到开发库 `eap_v1_local`。

## 阶段 1 · 页数透传
- [x] 1.1 `pdfjs.mjs` 超页抛错带 `pages`，外层 catch 保留 `pages`。
- [x] 1.2 `runner.mjs` 错误 JSON 输出 `pages`。
- [x] 1.3 `runner.ts` `fail()` 支持 `pages`，在 `result.error` 分支透传。
- [x] 1.4 `worker-task.ts` 失败分支把 `pages` 传给 `repository.fail`。
- [x] 1.5 `parsing-repository.ts` `fail()` 接收 `pages` 并写入 `total_pages`。

## 阶段 2 · 文案与展示
- [x] 2.1 `labels.ts` `parseErrorReason(code, pages)`：`limit_exceeded` 且 `pages > 200` 时输出「共 N 页，超过 200 页上限。」。
- [x] 2.2 `workspace.tsx` `parseHint(status, errorCode, parseTotal)`，列表传 `item.parseTotal`。
- [x] 2.3 `preview.tsx` 传 `job?.totalPages`。

## 阶段 3 · 验证
- [x] 3.1 更新/新增单测；`pnpm typecheck`、`pnpm lint`、`pnpm test` 全绿（176 passed / 69 skipped）。
- [x] 3.2 重跑「最简单的图形与最复杂的信息.pdf」：worker 报 `limit_exceeded`（`pages: 213`），DB 落库 `total_pages=213`、`error_code=limit_exceeded`，`/api/documents` 返回 `parseTotal=213`、`parseError=limit_exceeded`。

---

## 当前状态
- 阶段 0–3 已全部完成并验证通过（typecheck / lint / test 全绿），端到端数据链路已核实。
- 迁移 `007` 已应用到开发库 `eap_v1_local`；测试库 `eap_v1_test` 未变更（如需集成测试可另跑）。
- 陈旧 worker（PID 9905，旧代码）已停止，并以新代码重启 `corepack pnpm parse:worker`，避免再误记失败原因/页数。
- 诊断结论：该文件 **213 页**，超过 200 页上限；文档 id `ddc25597-357c-44a9-8801-ed11b500e066`。
