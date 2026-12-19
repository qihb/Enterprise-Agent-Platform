# 企业级 SaaS 界面优化 · 落地计划

**目标**：把现有「杂志文艺风」单页样式改造为「专业克制型 SaaS」企业后台观感 —— 统一设计令牌、加入应用外壳与导航、增强表格与列表操作、规范组件与反馈机制。视觉方向：白底/浅灰中性色 + 品牌绿主色 + 系统字体栈 + 内联 SVG 图标。

**技术栈 / 约束**：
- Next.js 16 App Router + React 19 + 全局 CSS（`globals.css`）；不引入 UI 库，不引外部字体 / 图片 / 图标资源。
- 硬边界（来自现有测试）：不得改动被断言的可见文案与结构 —— `<main>`、`type="file"`、「资料库」「上传 PDF」「跨资料库提问」「资料列表」「本地保存尚未配置」等；保留 `qa-citation` 类名；页面不得出现 `<img>`/`<iframe>` 与外部 `http(s)://` 资源（[page.test.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/app/page.test.tsx#L29-L34)）。
- 遵循 [agent.md](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/agent.md)：按功能组织代码；不新增独立历史文档；每步以 `typecheck` / `lint` / `test` 三项通过为准。

**涉及文件**：
- 修改：[globals.css](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/app/globals.css)、[layout.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/app/layout.tsx)、[workspace.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/documents/workspace.tsx)、[preview.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/documents/preview.tsx)、[qa-panel.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/documents/qa-panel.tsx)、[login-view.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/auth/login-view.tsx)、[permissions-view.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/views/auth/permissions-view.tsx)、[login/page.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/app/login/page.tsx)、[admin/permissions/page.tsx](file:///Users/qihaibing/Documents/Trae/enterprise-agent-platform/src/app/admin/permissions/page.tsx)
- 新增：外壳与基础组件目录（建议 `src/views/shell/`、`src/views/ui/`）

**关键决策**（已确认）：主色沿用品牌绿；图标用内联 SVG。**本轮不含**：暗色模式、后端批量接口（批量选择仅前端态，不新增后端调用）。

**执行约定**：本文件仅为计划；由用户指定步骤后再执行，每完成一步勾选 `- [ ]` 并更新「当前状态」。

---

## 阶段 0 · 设计令牌与基础样式
- [x] 0.1 在 `globals.css` 建立令牌：中性灰阶（白/浅灰底）、语义色（primary=品牌绿 / success / warning / danger / info）、圆角、阴影层级、间距刻度、系统字体栈
- [x] 0.2 重定义排版层级（标题 / 正文 / 辅助的字号-字重-行高），提升正文对比度与可读性
- [x] 0.3 全局背景由暖米色改为白 / 浅灰，主色克制使用

## 阶段 1 · 应用外壳与导航
- [x] 1.1 新增 AppShell：左侧导航 + 顶栏（面包屑 + 当前用户 + 账号菜单）+ 内容区
- [x] 1.2 导航项内联 SVG 图标：资料库 / 权限配置 / 账号
- [x] 1.3 三页（资料库、登录·账号、权限配置）接入外壳，保留 `<main>` 与全部文案

## 阶段 2 · 表格与列表操作
- [x] 2.1 表格工具条：列排序（文件名 / 大小 / 上传时间 / 状态）、分页（替换一次性渲染 200 条）、结果计数
- [x] 2.2 行悬浮高亮 + 固定表头 + 状态统一用 Tag / Badge
- [x] 2.3 操作区主次分级：主操作常显，次要 / 危险操作收进行内「更多」菜单

## 阶段 3 · 组件规范与反馈状态
- [x] 3.1 统一按钮变体（primary / secondary / ghost / danger）与输入 / 下拉 / 标签 / 卡片 / 弹层规范，迁移现有散落样式
- [x] 3.2 引入 Toast（可堆叠、自动消失），替换仅行内 `operation-notice` 的反馈
- [x] 3.3 列表加载骨架屏 + 统一空态 / 错误态；进度条样式统一
- [x] 3.4 预览与问答面板样式对齐新规范

---

## 当前状态
- 全部阶段已落地：设计令牌与基础样式、应用外壳与导航（资料库 / 账号 / 权限配置三页接入）、表格排序 / 分页 / 操作分级、按钮变体与 Toast / 骨架屏 / 空态、预览与问答面板对齐。
- 校验：`pnpm typecheck` / `pnpm lint` / `pnpm test` 三项通过（221 passed / 71 skipped）。
- 本轮未含：暗色模式、后端批量接口（批量选择仅前端态，不新增后端调用）。
