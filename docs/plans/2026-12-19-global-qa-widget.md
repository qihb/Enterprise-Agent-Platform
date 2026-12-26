# 全局问答窗口 + 聊天记忆 · 落地计划

> 交付记录。本文记录 `013` 的「按用户单线程聊天记忆（明文）」落地过程；其后 [聊天上下文重构计划](2026-12-19-chat-context-best-practices.md) 已升级为多会话、加密消息与滚动摘要（`014`），现行行为见[问答架构](../architecture/qa-agent-architecture.md)。

**一句话**：把资料库页里的「跨资料库提问」搬到一个全站右下角的悬浮窗口；打开就能聊，关掉再打开、刷新、切页都还记得之前的对话。

**技术栈 / 约束**：Next.js App Router + TypeScript(Strict)；零依赖 UI（原生 React + 自建 Design Tokens + 现有 `components/ui`）；问答口径（可见性、逐份外发判定、编排）完全不变；写操作走同源校验 + 审计；记忆按登录用户隔离。

**涉及文件**：

- 新增 `src/db/migrations/013_chat_memory.sql`
- 新增 `src/db/chat-repository.ts`（记忆读写）
- 改 `src/db/client.ts`（新增记忆仓储工厂）
- 改 `src/app/api/query/route.ts`（跨库提问接入记忆）
- 新增 `src/app/api/chat/messages/route.ts`（读取历史 / 清空会话）
- 新增 `src/views/chat/qa-widget.tsx`（右下角悬浮窗口）
- 改 `src/views/shell/app-shell.tsx`（挂载窗口）
- 改 `src/views/documents/workspace.tsx`（移除旧区块、支持引用跳转参数）
- 改 `src/db/schema.test.ts`、`src/views/documents/*.test.tsx`、新增窗口测试
- 改 `docs/architecture/project-architecture.md`（问答历史改为服务端持久化）

**关键决策**（已确认）：

- 聊天记忆：**服务端按用户持久化**——对话存库，按登录用户归属；跨刷新、关窗重开、切页都能接着聊。
- 入口取舍：全局窗口**取代**资料库页的「跨资料库提问」区块；资料预览里的「针对这份资料提问」**保留原样**。

**假设（待确认）**：

- 窗口挂在 `AppShell` 里，因此资料库页和权限配置页都会出现，只在已登录时显示。
- 一个用户同一时间只有一条对话线程；「新对话」即清空重来。多会话管理不在本次范围。

**执行约定**：本文件仅为计划；由你指定步骤后再执行，每完成一步勾选 `- [ ]`。不提交 Git、不改全局数据库认证。

---

## 1. 需求描述

- 资料库页里内嵌的「跨资料库提问」区块，改成一个**全站右下角的悬浮入口**；点图标弹出聊天窗口，可随时收起。
- 窗口要带**聊天记忆**：同一用户的对话在服务端保存，刷新、关闭再打开、切换页面后都能续聊。
- 资料预览里的「针对这份资料提问」保持不变。

## 2. 现状

- 「跨资料库提问」是资料库页里的一段内嵌表单（`QuestionPanel`），单份资料提问与它共用同一组件。
- 对话历史**只在前端内存里**，最多带最近 8 轮随请求发给服务端；服务端**不落库**，刷新即丢（见 `docs/architecture/project-architecture.md`）。
- 接口：跨库 `POST /api/query`、单份 `POST /api/documents/[id]/query`，请求体含 `question` + `history`。
- 目前**没有**任何会话 / 消息表，也**没有**记忆读写接口。

## 3. 改动方式

- [x] 在现有功能上修改：跨库提问接口接入服务端记忆；资料库页移除旧区块。
- [x] 开发新功能：聊天记忆表与读写接口；右下角全局悬浮窗口组件。

## 4. 后端设计

### 4.1 表结构和字段改动

- 新增 `eap.chat_messages`（聊天消息，按用户归属，只追加）：
  - `id` uuid 主键；
  - `user_key` text —— 归属用户，非空；
  - `role` text —— 仅 `user` / `assistant`；
  - `content` text —— 问题或答案正文，长度 1～4000；
  - `citations` jsonb 可空 —— 助手回复的引用列表（供重开时还原出处），必须是数组；
  - `created_at` timestamptz 默认 `now()`；
  - 索引 `(user_key, created_at DESC, id DESC)`；
  - 表权限：回收 PUBLIC，仅给 `eap_v1_app` `SELECT / INSERT / DELETE`（不授 `UPDATE`，保持只追加）。
- 修改：无。

### 4.2 逻辑流程

跨库提问（`POST /api/query`）：

1. 识别当前登录用户，从记忆表读取该用户最近 N 轮（N 沿用现有 `HISTORY_MAX_TURNS = 8`）。
2. 把读到的轮次当作 `history`，连同本次问题交给现有问答（口径完全不变）。
3. 问答成功后，把「本次问题」+「答案正文（含引用）」追加进记忆表，同一用户。
4. 返回答案给前端。

打开窗口 / 新对话：

1. 打开窗口：读取该用户最近若干轮，按时间正序返回，用于还原消息列表。
2. 新对话：删除该用户全部消息。

### 4.3 接口设计

- 新增 `GET /api/chat/messages` —— 返回当前用户最近若干轮问答（含引用），用于窗口恢复。
- 新增 `DELETE /api/chat/messages` —— 清空当前用户会话（「新对话」）。
- 新增写入：不单独暴露接口；消息写入由跨库提问 `POST /api/query` 内部完成。
- 修改 `POST /api/query` —— 跨库提问改为「服务端取历史 → 提问 → 落库」；请求体只需 `question`（前端不再传 `history`）。
- 不变 `POST /api/documents/[id]/query` —— 单份资料提问仍用前端内存历史。

## 5. 前端设计

### 5.1 页面样式与交互

- **收起态**：右下角固定圆形图标按钮（`MessageCircle` 图标），仅登录后显示；点击展开，再点收起。
- **展开态**：右下角气泡窗口（约 380×560，窄屏自适应铺满），含：
  - 头部：标题「资料库问答」+「新对话」+ 关闭；
  - 消息列表（可滚动）：用户问题与助手回复分气泡展示；助手回复复用现有 `AnswerView`（来源、出处按钮、本地拦截提示）；
  - 底部：输入框 + 发送，沿用 `QUESTION_MAX_CHARS = 200` 与 `canAsk` 校验。
- **记忆**：首次展开 `GET /api/chat/messages` 拉历史并渲染；每次提问 `POST /api/query`，成功后把本轮问答追加到本地列表；「新对话」调 `DELETE` 并清空本地列表。组件在路由切换时会重挂载，靠服务端记忆重新拉取恢复，所以跨页 / 刷新都在。
- **出处跳转**：点引用跳到资料库页并定位到对应资料页（用 URL 参数 `/?doc=<id>&page=<n>`；`workspace` 读取参数打开预览）。已在资料库页则就地打开。

### 5.2 是否新增页面

- [x] 新增页面：无（窗口是全站悬浮组件，不是独立路由）。
- [x] 在原页面修改：`workspace.tsx` 移除「跨资料库提问」区块与相关状态；`app-shell.tsx` 挂载窗口。

## 6. 执行清单（勾选用）

> 读法：每一项先说「这一步动了什么」，再说「做完是什么样」。技术细节放上面的设计章节，这里只讲人话。

**阶段 1 · 后端记忆**

- [x] 1.1 建聊天记忆表
  - 做了什么：新增迁移文件，建一张按用户存问答消息的表。
  - 结果：`src/db/migrations/013_chat_memory.sql`；迁移**尚未应用**到任何数据库（见「关键待授权点」）。
- [x] 1.2 记忆读写仓储
  - 做了什么：加「取最近若干轮」「追加一轮」「清空」三个方法，并在客户端工厂暴露。
  - 结果：`src/db/chat-repository.ts`（`PgChat`）、`src/db/client.ts`（`chatRepository`）。
- [x] 1.3 跨库提问接记忆
  - 做了什么：提问前读历史、提问后把本轮问答落库，问答口径不变。
  - 结果：`src/app/api/query/route.ts` 改为「服务端取历史 → 提问 → 落库」，请求体只收 `question`。
- [x] 1.4 记忆接口
  - 做了什么：加「读取历史」和「清空会话」两个接口。
  - 结果：`src/app/api/chat/messages/route.ts`（`GET` / `DELETE`）。
- [x] 1.5 后端测试
  - 做了什么：补记忆读写与两个接口的单元测试（含未登录 / 越权）。
  - 结果：新增 `src/app/api/chat/messages/route.test.ts`；`src/db/schema.test.ts` 覆盖 `chat_messages` 表（数据库相关用例在无 `EAP_TEST_MIGRATION_URL` 时跳过）。

**阶段 2 · 前端全局窗口**

- [x] 2.1 悬浮窗口组件
  - 做了什么：新建右下角图标入口 + 弹出聊天窗口的组件。
  - 结果：`src/views/chat/qa-widget.tsx`。
- [x] 2.2 挂到应用外壳
  - 做了什么：在应用外壳里渲染该组件，登录后资料库页与权限配置页都能用。
  - 结果：`src/views/shell/app-shell.tsx`（`{user ? <QaWidget /> : null}`）。
- [x] 2.3 接入记忆
  - 做了什么：打开拉历史、提问后追加、「新对话」清空。
  - 结果：首次展开 `GET /api/chat/messages`，「新对话」`DELETE`，提问 `POST /api/query`。
- [x] 2.4 出处跳转
  - 做了什么：点引用跳到资料库并定位到对应资料页。
  - 结果：`/?doc=<id>&page=<n>`；`workspace.tsx` 由 URL 推导预览并就地打开。
- [x] 2.5 移除旧入口
  - 做了什么：删掉资料库页的「跨资料库提问」区块与因此闲置的状态。
  - 结果：`workspace.tsx` 移除 `QuestionPanel` 跨库区块与 `crossQuestion` 状态。
- [x] 2.6 前端测试
  - 做了什么：补窗口开关、历史渲染、新对话清空的测试。
  - 结果：新增 `src/views/chat/qa-widget.test.tsx`；更新 `src/views/documents/workspace.test.tsx`、`src/app/page.test.tsx`。

**阶段 3 · 验证**

- [x] 3.1 静态检查与单测
  - 做了什么：跑 `pnpm typecheck && pnpm lint && pnpm test`。
  - 结果：三项全部通过；接入测试库后全套 **315 passed / 0 skipped**（原 72 条需真实数据库的集成用例已一并跑通）。
- [ ] 3.2 手工回归
  - 做了什么：登录后走查——提问、关闭重开、刷新、切页后仍记得上下文；「新对话」清空；点出处能跳转。
  - 结果：待执行（迁移已应用，需在浏览器连开发库实测）。

---

## 关键待授权点

- [x] 应用迁移 `013_chat_memory.sql`：已用 `eap_v1_migrator`（`ALLOW_DATABASE_MIGRATION=yes`）应用到开发库 `eap_v1_local` 与测试库 `eap_v1_test`；已核实表结构、`eap_v1_app` 仅 `SELECT/INSERT/DELETE`（无 `UPDATE`）、`chat_messages_user_recent` 索引均就位。
- 聊天正文（问题与答案文本）落库——带来隐私面；确认是否接受明文存储，或需要复用现有加密能力再落库。
- 引用跳转改用 URL 参数（`/?doc=&page=`）打开预览——确认可接受这种跳转方式。

## 约束（不变）

- 问答口径与权限判定完全不变：可见性、逐份外发判定、编排逻辑、单份资料提问路径都不动。
- 写操作保持同源校验；问答审计沿用现有事件，不新增正文记录。
- 记忆按登录用户隔离，越权读取一律拒绝。
- 只追加消息，不设置 `UPDATE` 权限。

## 已确认决策

1. 聊天记忆：服务端按用户持久化（跨刷新 / 关窗重开 / 切页都保留）。
2. 入口取舍：全局窗口取代「跨资料库提问」区块，单份资料提问保留。
3. 记忆以服务端为准：跨库提问接口改为服务端取历史，不再依赖前端传 `history`。

## 当前状态

- 阶段 1、2 已按计划全部落地；阶段 3.1 已通过（全套 315 passed / 0 skipped）。
- 迁移 `013_chat_memory.sql` 已应用到开发库 `eap_v1_local` 与测试库 `eap_v1_test`（`eap_v1_migrator`，`ALLOW_DATABASE_MIGRATION=yes`），表结构、权限、索引均已核实。
- 阶段 3.2 手工回归待执行（需在浏览器连开发库实测）。
- 相关文档已同步：`docs/architecture/project-architecture.md`、`docs/architecture/qa-agent-architecture.md`。
- 待用户确认：正文落库隐私、URL 跳转方式。
- 未提交 Git。
