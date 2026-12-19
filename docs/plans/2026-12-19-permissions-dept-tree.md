# 权限配置改部门树 + 去掉设置功能 · 落地计划

**目标**：① 去掉与权限配置重复的「设置」功能；② 把「权限配置」改为左右两栏——左列部门组织树、右列人员，点击部门按（含子部门）口径过滤人员。

**技术栈 / 约束**：Next.js App Router + TypeScript(Strict)；零依赖 UI（自建 Design Tokens + 现有 `components/ui`）；**后端接口与权限判定完全不变**，本次仅动前端视图与导航。

**涉及文件**：

- 改 `src/views/shell/app-shell.tsx`（移除「设置」导航项与 `settings` nav key）
- 删 `src/app/settings/page.tsx`
- 删 `src/views/settings/settings-view.tsx`
- 改 `src/views/auth/permissions-view.tsx`（两栏布局 + 部门树）
- 改 `docs/plans/2026-12-19-settings-page.md`（标注本计划取代其结论）

**关键决策**（已确认）：

- **设置仅删 UI**：只移除导航项 + `/settings` 页面 + `SettingsView`；保留 `/api/auth/mock/org-state` 接口与 `mock-provider`（`auth.test.ts`、`authz.integration.test.ts` 仍引用，`/api/auth/me` 也复用 `listMockAccounts`）。
- **部门树过滤口径**：含子部门——选中某部门时，右侧显示该部门及其所有子部门的成员（复用 `expandSubtree` 口径，前端本地计算）；树顶部提供「全部」节点，默认选中「全部」展示全部可见成员。
- **右侧人员区**：保留现有表格与全部操作（上传权限开/关、部门管理员与下放分配权），仅在此基础上按选中部门过滤。
- 不改后端接口、权限判定与数据模型。

**执行约定**：本文件仅为计划；由你指定步骤后再执行，每完成一步勾选 `- [ ]`。

---

## 阶段 0 · 去掉设置功能

- [x] 0.1 `app-shell.tsx`：`NAV_ITEMS` 移除 `settings` 项、`ShellNavKey` 去掉 `"settings"`、移除 `Settings` 图标导入。
- [x] 0.2 删除 `src/app/settings/page.tsx` 与 `src/views/settings/settings-view.tsx`。
- [x] 0.3 `docs/plans/2026-12-19-settings-page.md` 顶部加注：该页已废弃，被本计划取代。

## 阶段 1 · 权限配置两栏布局

- [x] 1.1 骨架：`<main>` 顶部仍为标题 + 权限告警；下方改两栏网格（左窄右宽），窄屏堆叠为上下。
- [x] 1.2 左列「部门组织」卡片：由 `departments`（`id/name/parentId`）递归构建树；含「全部」根节点；支持展开/收起、选中态高亮；每行显示部门名与成员数。
- [x] 1.3 联动：选中部门 → 右侧显示 `expandSubtree(departments, [deptId])` 命中的成员；「全部」显示全部可见成员。
- [x] 1.4 右列人员：沿用现有表格与操作；表头区域显示当前范围（部门名 / 全部）与人数、保留「刷新」。

## 阶段 2 · 验证

- [x] 2.1 `pnpm typecheck && pnpm lint && pnpm test` 全绿（typecheck ✓、lint ✓、236 passed / 72 skipped）。
- [x] 2.2 HTTP 回归（对本地 dev server）：`/settings` → 404（路由已移除）；`/admin/permissions`、`/` → 307（未登录跳登录，门禁正常）。两栏树筛选与操作属客户端交互，需登录后在浏览器走查。

---

## 当前状态

- 已全部执行完成。
- 附带修复：`workspace.tsx` 发布弹窗残留的 `setPublishExternal(false)`（前序移除外发选项时遗留），已删除该分支，typecheck 恢复通过。
- 说明：`mockUsers` 仍由 `/api/auth/me` 返回（不再有消费方），本次未清理，避免扩大范围。
