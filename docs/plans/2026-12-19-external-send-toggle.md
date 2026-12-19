# 独立的「批准外发」操作 · 落地计划

**目标**：给每份资料一个独立开关，单独控制「是否允许发送到外部大模型」，不再把它绑死在「发布给部门」弹窗里。开关打开→该资料可参与 L1 归纳；关闭→只走 L0 切片匹配。

**技术栈 / 约束**：Next.js App Router + TypeScript(Strict)；零依赖 UI（原生 React + 自建 Design Tokens）；所有写操作需同源校验 + 审计；审计只记元数据不记正文；密级 `restricted` 恒不可外发（沿用 publish 的硬约束）。

**涉及文件**：

- 新增 `src/db/migrations/012_audit_external_updated.sql`
- 改 `src/db/repository.ts`、`src/modules/documents/types.ts`、`src/modules/documents/service.ts`
- 新增 `src/app/api/documents/[id]/external/route.ts`（含 `route.test.ts`）
- 改 `src/views/documents/workspace.tsx`、`src/views/documents/workspace.test.tsx`
- 改 `src/db/schema.test.ts`（审计事件类型断言）、`src/modules/documents/service.test.ts`

**关键决策**（已确认）：

- 入口：行内「更多」菜单里新增一项，与「发布给部门」并列。
- 权限：与发布一致，走 `canManage`（文件所有者或该部门管理员）。
- 附加行为：写审计事件；`restricted` 资料禁止外发；解析失败 / 未提取到正文的资料禁用开关。
- 外发判定逻辑本身不改（仍按 `external_allowed` + 非 `restricted`，与共享范围无关）。

**执行约定**：本文件仅为计划；由你指定步骤后再执行，每完成一步勾选 `- [ ]`。

---

## 阶段 0 · 数据与审计
- [x] 0.1 新增迁移 `012_audit_external_updated.sql`：`audit_events_event_type_check` 增加 `document.external_updated`，并把它加入 `audit_events_document_required` 列表。（文件已写好，**尚未应用到数据库**）
- [x] 0.2 同步 `schema.test.ts` 中对事件类型与必填约束的断言。

## 阶段 1 · 后端
- [x] 1.1 `types.ts`：`DocumentRepository` 增加 `setExternalAllowed?(id, externalAllowed, actor)`。
- [x] 1.2 `repository.ts`：实现 `setExternalAllowed` —— 事务内 `FOR UPDATE` 取记录、`canManageRecord` 校验、密级 `restricted` 时拒绝、`UPDATE external_allowed`、写 `document.external_updated` 审计（metrics 仅含取值）。
- [x] 1.3 `service.ts`：`DocumentService.setExternalAllowed(id, value)` —— `UUID` 校验、`boolean` 校验、转发仓储、返回 `documentView`。
- [x] 1.4 新增路由 `POST /api/documents/[id]/external`：`authorize(true)` + `requireActor` + 调服务；越权按 404 返回。
- [x] 1.5 补单测：`service.test.ts`、`route.test.ts`（含越权 / 受限 / 非法取值）。

## 阶段 2 · 前端
- [x] 2.1 `workspace.tsx`：新增 `toggleExternal(item)`，成功后 `loadAll` + toast。
- [x] 2.2 `DropdownMenuMore` 增加菜单项，文案随当前状态切换（「允许外发到外部大模型」/「禁止外发到外部大模型」）。
- [x] 2.3 禁用规则：`classification === "restricted"` 或 `parseStatus ∈ {failed, no_text}` 时置灰并以 `title` 给出原因。
- [x] 2.4 补前端测试：`externalLockReason` 的禁用原因分支。
- [x] 2.5 同步受影响的文档：`docs/architecture/overview.md`（接口表 + 外发边界）、`docs/architecture/qa-agent-architecture.md`（评测与外发）。

## 阶段 3 · 验证
- [x] 3.1 `pnpm typecheck && pnpm lint && pnpm test` 全绿（231 通过 / 72 跳过）。
- [ ] 3.2 手工回归：私有资料 → 开外发 → 跨库提问走 L1；关外发 → 回 L0。（待迁移应用后由你在浏览器验证）

---

## 当前状态
- 阶段 0～3.1 已完成；迁移 `012_audit_external_updated.sql` 已应用到开发库 `eap_v1_local` 与测试库 `eap_v1_test`（`eap_v1_migrator`，`ALLOW_DATABASE_MIGRATION=yes`），已核实约束 `audit_events_document_required` 含 `document.external_updated`。
- 仅剩 3.2 手工回归：私有资料 → 开外发 → 跨库提问走 L1；关外发 → 回 L0。由你在浏览器验证。
- 附加行为按约定实现：写审计 `document.external_updated`；`restricted` 恒不可外发（前端置灰 + 后端 400 双重拦截）；`failed` / `no_text` 的资料开关置灰。
- 已先行完成（前序对话）：`service.ts` 增加「无正文资料不参与外发判定」豁免；数据库已将两份简历 `external_allowed` 置为 true。
