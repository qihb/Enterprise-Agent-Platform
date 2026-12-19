# 设置页（迁移“测试组织模拟”） · 落地计划

> ⚠️ 已废弃：该「设置」页与「权限配置」重复，已按 [2026-12-19-permissions-dept-tree.md](./2026-12-19-permissions-dept-tree.md) 移除（仅删 UI，`/api/auth/mock/org-state` 接口保留）。本文档仅作历史记录。

**目标**：登录页精简为“纯居中登录卡片”——去掉左侧导航（EAP 品牌 + 资料库/账号）与“测试组织模拟”；把测试组织模拟迁入新增的“设置”页（`/settings`），登录后可见，且仅在 mock 身份源下展示。

**技术栈 / 约束**：
- Next.js App Router；设置页为服务端组件，沿用现有 `requireActor()` 门禁。
- `/api/auth/me` 已返回 `provider / departments / mockUsers`，`/api/auth/mock/org-state` 保持不变，设置页直接复用，无需新增接口。
- 侧边栏导航由 [app-shell.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/shell/app-shell.tsx) 的 `NAV_ITEMS` 驱动。

**涉及文件**：
- 修改：[login-view.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/auth/login-view.tsx)（去 AppShell 与组织模拟）、[app-shell.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/shell/app-shell.tsx)（回退 `showTopbar`、新增“设置”菜单项）、[icons.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/ui/icons.tsx)（新增 `SettingsIcon`）、[globals.css](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/app/globals.css)
- 新增：`src/app/settings/page.tsx`、`src/views/settings/settings-view.tsx`

**关键决策**：
1. **登录页脱离 AppShell**：既然要去掉整个左侧导航，登录页改为独立居中布局（不再套 AppShell）。因此上一轮为登录页加的 `showTopbar` 开关会变成死代码，本次一并**回退**。
2. **设置页按身份源分流**：飞书（生产）身份源下不渲染“测试组织模拟”区块，仅给出说明；mock 下完整展示调岗 / 停用 / 恢复默认组织。
3. **菜单开放范围**：设置页菜单项对全部已登录用户可见；页面本身同样受 `requireActor()` 保护。

**执行约定**：本文件仅为计划；由你指定步骤后再执行，每完成一步勾选 `- [ ]` 并更新「当前状态」。不提交 Git。

---

## 阶段 0 · 登录页精简 + 导航调整
- [x] 0.1 `login-view.tsx`：去掉 `AppShell` 包裹与“测试组织模拟”折叠区，改为独立居中登录卡片；移除不再用到的 `load` / `updateOrg` 等逻辑与状态。
- [x] 0.2 `app-shell.tsx`：回退 `showTopbar` 开关；`ShellNavKey` 增加 `settings`，`NAV_ITEMS` 增加“设置”项；`icons.tsx` 新增 `SettingsIcon`。

## 阶段 1 · 设置页
- [x] 1.1 新增 `src/app/settings/page.tsx`（服务端组件 + `requireActor()` 门禁）。
- [x] 1.2 新增 `src/views/settings/settings-view.tsx`：拉取 `/api/auth/me`；mock 下渲染“测试组织模拟”（恢复默认组织 / 调岗 / 停用·恢复），飞书下显示“当前身份源不支持该功能”的说明。
- [x] 1.3 `globals.css`：把原 `.login-org*` 样式迁移/改写为设置页样式（`.settings-org*`），删除登录页已无用样式；`.login-page` 补 `min-height:100dvh` 居中。

## 阶段 2 · 验证
- [x] 2.1 `pnpm run typecheck`、`pnpm run lint`、`pnpm test`、`pnpm run build` 全部通过。
- [x] 2.2 走查：登录页仅剩居中登录卡片（无左侧导航）；登录后侧边栏出现“设置”，设置页可完成调岗 / 停用 / 恢复默认组织。
  - 说明：Chrome DevTools MCP 报 `DEFAULT_MAX_NODE_IDS` 模块导出错误，无法做可视化走查；改用 HTTP 级验证（curl + Cookie 会话）覆盖同一路径。

---

## 当前状态
- 全部步骤已完成（“全做”）。
- 验证结果：
  - `typecheck` / `lint` / `test`（225 passed, 71 skipped）/ `build`（含 `/settings` 路由）均通过。
  - HTTP 走查：未登录 `/settings` → 307 跳 `/login`；mock 登录后 `/` 与 `/settings` 均 200；SSR HTML 含“设置”与 4 个 `app-nav-item`（资料库 / 权限配置 / 账号 / 设置）。
  - 接口走查：`POST /api/auth/mock/org-state` 调岗（emp-a→财务部）经 `/api/auth/me` 复核生效；停用 emp-b、恢复默认组织均 200，reset 后 emp-a 回到研发部；退出登录后 `/settings` 恢复 307 跳转。
- 备注：浏览器可视化走查受阻于工具报错，待 MCP 修复后可补做。
