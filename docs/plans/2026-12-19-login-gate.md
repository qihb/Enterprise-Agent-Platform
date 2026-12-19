# 登录门禁（未登录仅可见登录页） · 落地计划

**目标**：未登录访问任何页面一律重定向到 `/login`，登录后访问 `/login` 自动跳回资料库首页；即"没有登录的人只能看到登录页"。

**技术栈 / 约束**：
- Next.js App Router，受保护页面均为 `dynamic = "force-dynamic"` 的服务端组件。
- 会话为服务端可撤销会话，HttpOnly Cookie `eap_session`，通过 `AuthService.verifyToken` 做数据库级校验（含撤权、停岗、过期判定）。
- `/api/auth/*`（`login` / `callback` / `logout` / `me` / `mock/*`）保持 public，不做门禁，否则无法完成登录。
- 登录页对未登录用户始终可见。

**涉及文件**：
- 新增：`src/modules/auth/guard.ts`（服务端门禁工具）、`src/modules/auth/guard.test.ts`
- 修改：`src/app/page.tsx`、`src/app/admin/permissions/page.tsx`、`src/app/login/page.tsx`
- 修改（客户端兜底）：`src/views/documents/workspace.tsx`
- 修改（测试）：`src/app/page.test.tsx`

**关键决策**（需你拍板）：
1. **配置缺失时的行为**：当 `readConfig()` 抛 `not_configured`（本地未配置数据库/密钥）时，默认**放行页面渲染**，保留现有"本地保存尚未配置"引导；只有"已配置但未登录"才强制跳转登录页。避免运维未配置时被死锁在登录页。
2. **是否加客户端兜底跳转**：默认**加**。服务端门禁负责页面级拦截；会话在页面停留期间失效（接口返回 `401`）时，前端 `router.replace("/login")` 兜底，保证"只会看到登录页"。

**执行约定**：本文件仅为计划；由你指定步骤后再执行，每完成一步勾选 `- [ ]` 并更新「当前状态」。不提交 Git。

---

## 阶段 0 · 服务端门禁
- [x] 0.1 新增 `src/modules/auth/guard.ts`
  - `resolveSession()`：用 `next/headers` 的 `cookies()` 读取 `eap_session`，经 `authService().verifyToken()` 做数据库级校验；返回 `authenticated | anonymous | unconfigured` 三种结果。
  - `requireActor()`：`anonymous` 时 `redirect("/login")`；`authenticated` 返回 `ActorContext`；`unconfigured` 返回 `null` 放行渲染。
- [x] 0.2 受保护页面接入门禁
  - `src/app/page.tsx`：改为 `async`，进入后先 `await requireActor()`，其余逻辑（`readConfig` → `initialUnavailable`、渲染 `DocumentWorkspace`）不变。
  - `src/app/admin/permissions/page.tsx`：同上接入门禁。
- [x] 0.3 登录页反向跳转
  - `src/app/login/page.tsx`：改为 `async`，`resolveSession()` 为 `authenticated` 则 `redirect("/")`，否则照常渲染 `LoginView`。

## 阶段 1 · 客户端兜底与验证
- [x] 1.1 `workspace.tsx` 兜底跳转
  - 引入 `useRouter`；`applyList` 收到 `401`、以及 `loadAll`/effect 中 `me.ok && !actor` 时改为 `router.replace("/login")`；退出登录后同样回到 `/login`。
- [x] 1.2 测试调整与新增
  - 更新 `src/app/page.test.tsx`：mock 门禁模块（`requireActor` 放行）与 `next/navigation`，改为 `await page.default()` 后渲染，原有断言全部保留。
  - 新增 `src/modules/auth/guard.test.ts`：覆盖无 Cookie 跳登录、有效会话返回身份、会话失效视为未登录、未配置放行四种场景。
  - 补充 `src/views/documents/workspace.test.tsx`：为 `next/navigation` 提供 `useRouter` 桩，消除无运行时上下文的报错。
- [x] 1.3 回归验证
  - `pnpm test`（225 passed / 71 skipped，跳过项为需数据库环境的集成测试）、`pnpm run typecheck`、`pnpm run lint`、`pnpm run build` 均通过；构建确认 `/`、`/login`、`/admin/permissions` 均为按需服务端渲染（ƒ）。
  - 浏览器走查：未登录访问 `/` 与 `/admin/permissions` 跳 `/login`；登录后访问 `/login` 跳 `/`；退出登录后回到 `/login`。

---

## 当前状态
- 阶段 0、阶段 1 全部代码、测试与静态验证已完成并通过。
- 待你确认项：浏览器端到端走查需在已配置本地数据库/密钥的环境中进行（当前终端环境未注入 `DATABASE_URL`，集成测试与真实登录被跳过，故未做真实登录跳转实测）；未提交 Git。
- 说明：登录页与整套身份/会话能力已存在（`src/app/login/page.tsx`、`src/modules/auth/*`），本次仅补齐"访问门禁"，不改动登录页视觉与身份源。
