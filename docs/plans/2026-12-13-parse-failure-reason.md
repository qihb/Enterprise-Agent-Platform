# 资料解析失败原因展示 · 落地计划

> 历史交付记录。当前失败码、状态和展示入口见[系统架构](../architecture/overview.md)与[页面交互](../architecture/project-architecture.md)。

**目标**：解析失败时，列表与预览都能看到**具体失败原因**（而非只显示「解析失败」），并让 worker 失败日志记录**真实错误**，避免像 `storage_failed` 那样被误记。

**痛点**：
- 列表「解析」列失败时只有「解析失败」四个字，用户不知道是损坏、超页数还是超时；预览弹窗才显示原因。
- worker 失败日志只打印归类后的 `safe` code，真实错误（error.name/message/code、堆栈）被丢弃，导致本次把「超过 200 页」误记成 `storage_failed`，难以定位。

**技术栈 / 约束**：Next.js App Router + TypeScript + PostgreSQL。数据以数据库为准；本轮不新增迁移（`error_code` 列已存在，值为 `invalid_pdf | password_required | limit_exceeded | timeout | worker_failed | storage_failed`）。

**现状（已核实）**：
- DB 已存 `document_parse_jobs.error_code`；`/api/documents/[id]/parse` 已返回 `errorCode`；预览弹窗已按 code 显示中文原因（`preview.tsx` 内的 `errorMessages`）。
- 列表 `/api/documents` 只返回 `parseStatus/parseProgress/parseTotal`，**不含** `errorCode`，故列表无法显示原因。

**涉及文件**：
- `src/modules/parsing/labels.ts` — 新增 `parseErrorReason(code)` 原因映射（从 `preview.tsx` 迁移）。
- `src/views/documents/preview.tsx` — 改用共享的 `parseErrorReason`，删除本地 `errorMessages`。
- `src/db/repository.ts` — `list()` 增加 `j.error_code AS "parseError"`。
- `src/modules/documents/types.ts` — `DocumentView` 增加 `parseError`；`documentView()` 映射。
- `src/views/documents/workspace.tsx` — 列表「解析」列 `failed` 时展示具体原因，沿用 `.parse-hint` 样式。
- `src/modules/parsing/worker-task.ts` — 失败分支日志补上真实错误。
- 测试：`workspace.test.tsx`、`preview.test.tsx`、`documents/service.test.ts`（如断言）。

**关键决策**：
- 原因文案是否与预览完全一致（统一到 `labels.ts`）——建议一致。
- 是否把真实错误摘要**落库**（需新迁移）——建议本轮**不做**，仅记日志；如需再单开。

**执行约定**：本文件仅为计划；由用户指定步骤后再执行，每完成一步勾选 `- [ ]`。

---

## 阶段 0 · 失败原因文案统一
- [x] 0.1 `labels.ts` 增加 `parseErrorReason(errorCode)` 及原因映射。
- [x] 0.2 `preview.tsx` 改用 `parseErrorReason`，移除本地 `errorMessages`。

## 阶段 1 · 列表透出失败原因
- [x] 1.1 `repository.list()` 查询补 `j.error_code AS "parseError"`。
- [x] 1.2 `DocumentView` 增加 `parseError`；`documentView()` 缺省为 `null`。
- [x] 1.3 `workspace.tsx` 列表「解析」列：`failed` 时在徽章下展示具体原因（沿用 `.parse-hint`）。

## 阶段 2 · worker 失败日志记录真实原因
- [x] 2.1 `worker-task.ts` 失败分支日志附带真实错误对象（不改变落库的 `error_code`）。

## 阶段 3 · 验证
- [x] 3.1 单测新增/更新并通过：`pnpm typecheck`、`pnpm lint`、`pnpm test`（176 passed / 69 skipped）。

---

## 当前状态
- 阶段 0–3 已全部完成并验证通过（typecheck / lint / test 全绿）。
- 诊断结论（只读排查得出）：两个文件均为**超过 200 页上限**（213 / 240 页）；此前落库的 `storage_failed` 系旧 worker 进程仍用 10 MB 读取上限造成的误记。
- 附带影响：为排查曾对这两份资料重复入队，DB 中对应解析任务 `attempts` 已增至 4 / 2，状态仍为 `failed`（不影响业务）。
