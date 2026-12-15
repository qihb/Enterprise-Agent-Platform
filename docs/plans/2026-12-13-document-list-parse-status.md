# 资料库：列表解析状态与操作引导 · 落地计划

> 历史交付记录。当前页面和解析流程见[页面交互与数据流](../architecture/project-architecture.md)。

**一句话**：在资料列表里直接看到每份文件「解析到哪一步」，并能就地一键触发解析；顶部补一行「上传 → 解析 → 提问」引导，让操作路径一目了然。

**痛点**：现在提示「解析需手动触发」，但列表只显示「已保存」，看不出哪份已解析、哪份没解析，也就不知道哪份能提问。

**技术栈 / 约束**：Next.js App Router + TypeScript；解析状态取自 `eap.document_parse_jobs`（与文档 1:1，`document_id UNIQUE`）；沿用现有 `parseLabel` 中文标签与状态徽章样式；列表接口维持既有鉴权与「无权即 404」语义。

**涉及文件**：
- `src/modules/documents/types.ts` — `DocumentView` 增加 `parseStatus` 字段。
- `src/db/repository.ts` — `PgDocuments.list()` 左连接 `document_parse_jobs` 取状态。
- `src/modules/parsing/labels.ts` — 新增，抽出 `parseLabel`，供列表与预览共用。
- `src/views/documents/preview.tsx` — 改为引用共享 `parseLabel`。
- `src/views/documents/preview.test.tsx` — 更新 `parseLabel` 的导入路径。
- `src/views/documents/workspace.tsx` — 解析列、行内「开始解析」、轮询刷新、顶部引导。
- `src/app/globals.css` — 解析徽章与引导条样式。
- 测试：`src/modules/documents/service.test.ts`、`src/app/api/documents/route.test.ts`（如断言列表结构则同步）。

**关键决策**（已确认）：
- 解析状态用**新增独立「解析」列**呈现，与「资料状态」两个维度分开。
- **列表内直接触发解析**（点「开始解析」入队），列表自动轮询刷新状态。
- 顶部**加一行操作引导**说明「上传 → 解析 → 提问」。

**执行约定**：本文件仅为计划；由用户指定步骤后再执行，每完成一步勾选 `- [ ]`。

---

## 阶段 0 · 数据层带上解析状态
- [x] 0.1 `DocumentView` 增加 `parseStatus: ParseStatus | null`；`list()` 左连接解析任务，无任务返回 `null`（映射为「尚未解析」）。
- [x] 0.2 补/改单元测试，确认列表返回解析状态且不影响既有字段。

## 阶段 1 · 列表新增「解析」列
- [x] 1.1 抽出 `parseLabel` 到共享模块，预览与列表共用。
- [x] 1.2 表头加「解析」列，按状态渲染徽章：尚未解析 / 等待解析 / 解析中 / 解析完成 / 部分页面未提取 / 未提取到正文 / 解析失败。
- [x] 1.3 样式与既有 `status-badge` 体系保持一致。

## 阶段 2 · 列表内触发解析
- [x] 2.1 未解析或失败的行，操作列显示「开始解析」，点击 `POST /api/documents/[id]/parse` 入队。
- [x] 2.2 存在「等待解析 / 解析中」时启动轮询，自动刷新列表状态直至完成，完成后停止。

## 阶段 3 · 操作引导
- [x] 3.1 顶部（上传区上方）加一行引导：先把 PDF 传上来，再手动触发解析，解析完成后即可在下方提问。

## 阶段 4 · 验证
- [x] 4.1 `pnpm lint` / `pnpm typecheck` / 相关单测通过。
- [ ] 4.2 端到端手测：上传 → 列表看到「尚未解析」→ 点「开始解析」→ 状态转「解析中 → 解析完成」→ 可提问。

---

## 当前状态
- 阶段 0–3 与 4.1 已完成：`pnpm lint`、`pnpm typecheck`、`pnpm test`（172 通过 / 69 跳过）全绿。
- 4.2 端到端手测待在有数据库与解析 worker 的环境执行（当前无运行环境，未验证）。
- 备注：`src/modules/parsing/labels.ts` 新增共享 `parseLabel`；`workspace.tsx` 新增 `parseTone` / `canStartParse` 辅助函数。
- 「状态」列表头改为「资料状态」，与新增的「解析」列区分两个维度。
