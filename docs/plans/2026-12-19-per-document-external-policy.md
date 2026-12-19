# 按资料区分的外发策略 · 落地计划

**目标**：把「一份不能外发就全部不给模型」改成逐份判定——已获准外发的资料照常交给模型归纳；未获准的资料不外发，但其命中的片段在本地展示并给出来源链接。

**技术栈 / 约束**：Next.js App Router + TypeScript(Strict)；零依赖 UI；审计只记元数据（行为、结果码、计数），不记问题正文与答案明文；未获准外发的资料正文一律不进入模型上下文（含工具取数结果）。

**涉及文件**：

- 改 `src/modules/qa/service.ts`（拆分本、外两路，改写合规判定与横幅标记）
- 改 `src/modules/qa/answer.ts`（新增本地命中片段透出）
- 改 `src/modules/qa/policy.ts`（清单标记 + 作答口径增加一条）
- 改 `src/views/documents/qa-panel.tsx`（本地命中小节 + 跳转）
- 测试：`src/modules/qa/service.test.ts`、`answer.test.ts`、`src/views/documents/preview.test.tsx`
- 文档：`docs/architecture/overview.md`、`docs/architecture/qa-agent-architecture.md`

**关键决策**（已确认）：

- 未获准外发资料的**元数据可以外发**（文件名 / 页数 / 解析状态），仅正文受保护；清单里对这类资料打标记，提示模型不得臆测其内容。
- 命中未获准资料时，展示**片段正文 + 页码 + 打开资料链接**（用户本就有权查看该资料，本地展示不越权）。
- 顶部横幅：**有则提示，无则不显**——整次未调用模型时显示原「本地合规回答」横幅；混合模式下不显示横幅，改由本地小节自带说明文案。

**执行约定**：本文件仅为计划；由你指定步骤后再执行，每完成一步勾选 `- [ ]`。

---

## 阶段 0 · 判定拆分
- [x] 0.1 `service.ts`：把范围内资料拆成「已获准」与「未获准」两组（沿用 `NO_EXTERNAL_CONTENT` 豁免），只要存在**至少一份已获准资料**即可启用模型与外部嵌入。
- [x] 0.2 `service.ts`：初始召回仍走全范围，随后按资料拆成「可外发片段（进模型）」与「本地片段（留本地）」；工具 `search` 只返回可外发片段，工具 `read` 对未获准资料直接拒绝。
- [x] 0.3 `service.ts`：审计拦截事件改为「确有内容留在本地」时记录；结果补 `localCitations`，整次未调用模型时仍置 `externalBlocked`。

## 阶段 1 · 作答与提示
- [x] 1.1 `answer.ts`：`AnswerResult` 增加 `localCitations`，入参接收本地片段并在结果中透出（L1 与 L0 都不放进模型上下文）。
- [x] 1.2 `policy.ts`：`documentListText` 支持标注未获准外发的资料；`ANSWER_POLICY` 增加一条「标注未获准外发的资料只能引用元数据，不得臆测其正文」。
- [x] 1.3 `policy.ts`：仅把可外发片段写入「相关正文片段」区（由调用方保证）。

## 阶段 2 · 前端
- [x] 2.1 `qa-panel.tsx`：`Answer` 增加 `localCitations`；`AnswerView` 渲染「因权限未外发，以下片段仅本地展示」小节，逐条给 文件名 · 页码 · 片段 + 「打开资料」跳转。
- [x] 2.2 保留原 `externalBlocked` 横幅（仅整次本地作答时出现）。
- [x] 2.3 补前端测试：本地小节的渲染与跳转。

## 阶段 3 · 测试与文档
- [x] 3.1 `service.test.ts`：新增混合场景用例（一份获准 + 一份未获准 → L1；断言未获准正文未出现在提示里、元数据出现在清单里、`localCitations` 含未获准片段）；保留并复核既有「单份未获准仍全本地」用例。
- [x] 3.2 `answer.test.ts` / `policy.test.ts`：补清单标记与口径断言。
- [x] 3.3 同步 `overview.md`、`qa-agent-architecture.md`：把「一票否决」改写为「按资料区分 + 未获准资料的正文留本地并给出处链接」。
- [x] 3.4 `pnpm typecheck && pnpm lint && pnpm test` 全绿。

---

## 当前状态
- 阶段 0–3 全部完成：`pnpm typecheck && pnpm lint && pnpm test` 通过（236 通过 / 72 跳过）。
- 关联前置：`012_audit_external_updated.sql` 已应用到开发库 `eap_v1_local` 与测试库 `eap_v1_test`；本计划不新增迁移。
