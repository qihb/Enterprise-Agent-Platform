# 聊天上下文、多会话历史与大模型交互重构 · 落地计划

**一句话**：按业界最佳实践重写聊天发往大模型的消息结构与上下文管理，同时补齐多会话历史列表、加密落库与切换能力，实现精准追问、长聊不爆窗口、回答流式输出且可随时停止，显著降低 Token 消耗。

---

## 1. 需求描述

- 改造发往大模型的消息结构：历史改用标准多轮角色，工具取数切换为 OpenAI 原生 `tools / tool` 协议，固定前缀稳定以命中模型前缀缓存，本轮检索片段只挂当前轮次。
- 增加多会话管理与历史查看：每个用户可保留多条独立会话，随时在窗口内查看历史会话列表、切换续聊、新建对话或删除单条会话，不再用「新对话」清空全部旧记录。
- 解决长对话上下文膨胀与注意力分散：按会话隔离上下文，引入分槽 Token 预算、追问独立改写与话题切换识别、只追加的滚动摘要压缩。
- 控制输出 Token 与等待体验：接入显式输出上限、真实 Token 计量、流式逐字输出与随时停止生成。
- 补齐长对话场景下的合规与隐私边界：聊天标题、消息正文与滚动摘要统一复用现有密钥加密落库；资料被撤回外发许可后，旧对话里的相关内容不再随历史外发给外部模型。

## 2. 现状

- 跨库聊天记录已按登录用户明文持久化在 `eap.chat_messages`，但每个用户只有一条全局对话线程，点击「新对话」会直接删除该用户全部历史消息，也没有历史会话列表可查看或切换。
- 单文档问答仍在前端内存保存最近 8 条，刷新即丢。
- 发给大模型只有 2 条消息（`system` + 单条 `user`），历史对话、全量资料清单、召回片段和工具结果全部拼在同一段 `user` 文本里；工具调用靠手写 `[[tool]]` 文本标记。
- 历史记录在入口截 8 条、在提示词层又二次截成 4 条（实际仅 2 轮问答），且放于 `user` 头部导致每轮前缀变化，无法命中前缀缓存。
- 检索前不做追问改写，含代词的追问容易召回不足并触发多轮工具取数，而每次取数都会整包重发前面全部上下文。
- 大模型调用未传 `max_tokens`、固定非流式、未采集 `usage` 真实 Token 数，且前端 30 秒硬超时在多步取数时容易误中断。
- 资料清单无上限全量注入；召回片段只在展示层截断 300 字，入模层没有总预算控制。
- 目前没有滚动摘要能力，也没有按当前外发权限二次过滤旧聊天历史的机制。

## 3. 改动方式

- [x] 在现有功能上修改：升级大模型适配器、提示词与编排层、聊天记忆表与仓储、跨库与单文档问答接口、全局问答窗与单文档问答面板。
- [x] 开发新功能：多会话表与会话列表/切换/删除接口、聊天密文加解密组件、分槽 Token 预算装配器、检索前追问改写与话题门控、滚动摘要表与异步压缩任务、历史外发权限二次过滤。

## 4. 后端设计

### 4.1 表结构和字段改动

- 新增表 `eap.chat_sessions`（会话表，迁移文件 `014_chat_sessions_and_summaries.sql`）：
  - `id` uuid 主键
  - `user_key` text 非空，归属登录用户
  - `title_cipher` bytea 可空（新会话一律加密写入首问前 30 字的密文；仅迁移自动补建的存量「历史对话」兜底会话可为空并由应用层显示默认标题）
  - `created_at` timestamptz 默认 `now()`
  - `updated_at` timestamptz 默认 `now()`，用于按最近活跃倒序排列会话列表
  - 索引 `(user_key, updated_at DESC, id DESC)`
  - 权限：回收 `PUBLIC`，授予 `eap_v1_app` `SELECT / INSERT / UPDATE / DELETE`（仅用于维护会话活跃时间与标题）
- 修改表 `eap.chat_messages`（同迁移 `014_chat_sessions_and_summaries.sql`）：
  - 新增 `session_id` uuid，外键关联 `eap.chat_sessions(id) ON DELETE CASCADE`
  - 新增 `content_cipher` bytea（AES-256-GCM 密文，AAD 绑定 `user_key + session_id + id`），同时放宽旧 `content` 列为可空并约束两者至少存其一；新写入一律只写 `content_cipher` 且 `content = NULL`，读取层兼容已有存量明文行
  - 存量兼容：迁移自动为已有消息但无会话的用户补建一条默认历史会话并回填 `session_id`，再对 `session_id` 加 `NOT NULL` 约束
  - 新增索引 `(user_key, session_id, created_at DESC, id DESC)`
  - 权限不变：仍仅授予 `eap_v1_app` `SELECT / INSERT / DELETE`（严格只追加、无 `UPDATE`）
- 新增表 `eap.chat_summaries`（按会话隔离的滚动摘要表，只追加、不更新）：
  - `id` uuid 主键
  - `user_key` text 非空，归属登录用户
  - `session_id` uuid 非空，外键关联 `eap.chat_sessions(id) ON DELETE CASCADE`
  - `through_message_id` uuid 非空，标识该会话已压缩到哪一条消息为止
  - `summary_cipher` bytea 非空（复用 `DOCUMENT_ENCRYPTION_KEY` 加密存储，不存明文列）
  - `message_count` integer 非空且大于 0，累计覆盖的消息条数
  - `created_at` timestamptz 默认 `now()`
  - 索引 `(user_key, session_id, created_at DESC, id DESC)`
  - 权限：回收 `PUBLIC`，仅授予 `eap_v1_app` `SELECT / INSERT / DELETE`（不授 `UPDATE`）
- 修改审计表：无（真实 Token 计量复用 `eap.audit_events.metrics` jsonb 列，不新增字段）。

### 4.2 逻辑流程

1. 鉴权与定位会话：跨库提问按当前登录用户校验传入的 `sessionId` 归属；未传 `sessionId` 时自动新建会话并加密写入标题；读取该会话最新一条摘要与摘要点之后的消息并解密。
2. 历史合规过滤：先完成本轮逐份外发判定得到受限资料集合，再核对该会话历史消息的引用列表，剔除引用了当前受限或禁外发资料的旧轮次正文。
3. 追问改写与话题门控：存在有效历史且允许调用外部模型时，先用辅助模型（`LLM_FAST_MODEL`，未配置则复用 `DEEPSEEK_MODEL`，`max_tokens: 150`）把当前问题改写为独立检索词并判断是否切换了新话题；改写失败或超时自动回退原问题。
4. 检索与清单降级：用改写后的独立查询执行双路召回并拆出本地/可外发片段；可见资料超过阈值（默认 30 份）时，清单改为一行汇总提示，引导模型按需调工具查清单。
5. 分槽预算装配：按「稳定前缀在前、动态内容在后」装配标准多轮消息：固定 `system`（含精简输出约束）→ 可选该会话滚动摘要 → 原生 `user / assistant` 交替历史（新话题则省略）→ 本轮 `user`（清单 + 按预算裁剪的 RAG 片段 + 当前问题）。
6. 原生工具取数与流式作答：通过 OpenAI 原生 `tools` 参数声明四个取数工具；模型返回 `tool_calls` 时以 `assistant(tool_calls)` + `tool(result)` 增量追加消息并继续下一轮（最多 2 轮），不再重拼前文；最终回答以流式逐段输出并透传客户端中止信号，同时设 `max_tokens`（默认 1024）。
7. 加密落库、审计与异步摘要：问答结束后加密写入本轮消息并刷新会话 `updated_at`，把 `promptTokens / completionTokens / cachedTokens` 写入审计指标；若该会话摘要点之后的未压缩消息超过 8 条，在响应完成后用辅助模型异步生成下一条滚动摘要并加密追加落库。

### 4.3 接口设计

- 新增接口：`GET /api/chat/sessions` —— 返回当前登录用户最近 50 条会话列表（服务端解密标题，按 `updated_at` 倒序，含 `id / title / updatedAt / messageCount`）。
- 新增接口：`POST /api/chat/sessions` —— 为当前登录用户创建一个空白新会话并返回会话信息。
- 新增接口：`DELETE /api/chat/sessions/[id]` —— 删除当前登录用户指定的单个会话（级联删除该会话的消息与摘要，越权一律拒绝）。
- 修改接口：`GET /api/chat/messages` —— 新增可选查询参数 `?sessionId=<uuid>`，服务端解密并返回指定会话的消息列表；不传时默认返回最近活跃会话的消息（保持向后兼容）。
- 修改接口：`DELETE /api/chat/messages` —— 支持可选 `?sessionId=<uuid>` 清空指定会话，保留兼容；删除会话主路径改为 `DELETE /api/chat/sessions/[id]`。
- 修改接口：`POST /api/query` —— 请求体新增可选 `sessionId`，返回体与 SSE `done` 事件均携带实际使用的 `sessionId`；当请求头带 `Accept: text/event-stream` 时返回 SSE 事件流（`status` / `delta` / `done` / `error`），并支持客户端断开时中止上游模型请求；默认仍兼容原 JSON 返回。
- 修改接口：`POST /api/documents/[id]/query` —— 同步支持 SSE 流式返回与客户端中止，默认保持 JSON 向后兼容。

## 5. 前端设计

### 5.1 页面样式与交互

- 全局问答窗头部新增「历史会话」按钮，并调整「新对话」语义：点击「新对话」直接开启一条空白会话，不再清空旧会话记录。
- 点击「历史会话」在窗口内展开会话列表面板，按最近活跃倒序显示会话标题与更新时间，支持点击任意会话切换查看完整问答与出处并在该会话继续追问。
- 会话列表每项提供删除按钮（带二次确认），删除后仅移除该条会话；若删的是当前会话，自动切到下一条或进入空白新对话。
- 首次展开悬浮窗自动恢复最近一次活跃的会话，无历史时显示引导提示；窄屏下会话列表与对话区全宽切换，不挤压阅读空间。
- 全局问答窗与单文档问答面板同步接入流式渲染：回答区实时逐字追加文本，等待与取数阶段显示清晰状态提示（例如「理解问题中」「查阅资料中」「生成回答中」）。
- 生成期间发送按钮切换为「停止」按钮，点击后立刻中止本次请求并保留已生成内容；取消 30 秒整轮硬超时，改为首包超时与流式保活。
- 回答完成后照常渲染来源标签、可点击出处跳转按钮与本地合规提示横幅。

### 5.2 是否新增页面

- [x] 新增页面：无（历史会话列表与切换内置在全局悬浮问答窗内，不新增独立路由）。
- [x] 在原页面修改：`src/views/chat/qa-widget.tsx`、`src/views/documents/qa-panel.tsx`。

## 6. 执行清单（勾选用）

> 读法：每一项先说「这一步动了什么」，再说「做完是什么样」。技术细节放上面的设计章节，这里只讲人话。

**阶段 1 · 模型通道与基础控本**

- [x] 1.1 升级大模型调用通道
  - 做了什么：支持多轮角色、原生工具调用、输出长度上限、真实用量回传、流式吐字与请求中止，并预留可选轻量模型配置。
  - 结果：已完成。`src/adapters/llm/types.ts` 新增 `ToolCall / ToolDefinition / TokenUsage / CompletionResult`；`api.ts` 的 `complete` 返回 `CompletionResult`，支持 `tools / max_tokens / stream`，流式逐段回调 `onDelta` 并按 `index` 增量拼装 `tool_calls`；`config.ts` 增加 `fastModel`（读 `LLM_FAST_MODEL`，留空回落主模型）。
- [x] 1.2 补齐成本观测指标
  - 做了什么：把每次问答的实际输入、输出与缓存命中用量记入现有审计事件。
  - 结果：已完成。`QueryStats` 增加 `promptTokens / completionTokens / cachedTokens`，编排层累计模型 `usage` 并写入 `document.queried.metrics`；审计仍不落问题 / 答案 / 片段明文。
- [x] 1.3 建立上下文预算装配器
  - 做了什么：按固定优先级与预算上限装入指令、摘要、历史和正文片段，超限自动裁剪。
  - 结果：已完成。新增 `src/modules/qa/context-budget.ts`：轻量 `estimateTokens`、分槽 `TOKEN_BUDGET`、`trimChunks / trimHistory / buildRoundUser / buildMessages`。

**阶段 2 · 上下文结构、合规与编排重构**

- [x] 2.1 重写消息组装与清单降级
  - 做了什么：改为固定前缀加标准多轮历史，拉齐保留轮数，大库资料清单改为按需查询。
  - 结果：已完成。`buildMessages` 按「固定 `system` → 摘要 → 原生多轮历史 → 本轮 `user`」装配；`policy.ts` 的 `documentListText` 在可见资料超过 `LIST_SUMMARY_THRESHOLD=30` 时降级为一行汇总。
- [x] 2.2 增加历史权限二次过滤
  - 做了什么：发往外部模型前核对旧对话出处，撤权或受限资料的历史内容不再外发。
  - 结果：已完成。`context-budget.ts` 的 `filterHistoryByPermissions` 在装配上下文前剔除引用受限 / 未获准外发资料的旧轮次正文。
- [x] 2.3 改造工具取数为原生增量协议
  - 做了什么：四个取数工具改为标准声明，多步取数按轮增量追加消息，并增加回答精简指令。
  - 结果：已完成。`tools.ts` 改为 `toolDefinitions / runToolCall`（OpenAI 原生 `tools / tool_calls / tool`，工具名 `documents_list` 等）；编排层以 `assistant(tool_calls)` + `tool(result)` 增量追加，最多 2 轮；输出 `max_tokens` 默认 1024。

**阶段 3 · 多会话加密存储、追问改写与滚动摘要**

- [x] 3.1 新建多会话与摘要加密存储及迁移
  - 做了什么：建立会话表与只追加摘要表，平滑归并旧消息，聊天标题、消息与摘要统一加密落库。
  - 结果：已完成。迁移 `src/db/migrations/014_chat_sessions_and_summaries.sql` 新建 `chat_sessions`、`chat_summaries`，`chat_messages` 增 `session_id / content_cipher` 并回填存量会话；`src/modules/qa/chat-crypto.ts` 复用 `DOCUMENT_ENCRYPTION_KEY`（AES-256-GCM，AAD 绑定 `user_key + session_id + id`）。迁移已应用到开发库 `eap_v1_local` 与测试库 `eap_v1_test`（`ALLOW_DATABASE_MIGRATION=yes` + 独立迁移角色 `eap_v1_migrator`）。
- [x] 3.2 新增历史会话管理接口
  - 做了什么：提供查看历史会话列表、新建空白会话、按会话拉取消息与删除单条会话能力。
  - 结果：已完成。新增 `src/app/api/chat/sessions/route.ts`（`GET` / `POST`）与 `src/app/api/chat/sessions/[id]/route.ts`（`DELETE`）；`src/app/api/chat/messages/route.ts` 支持可选 `?sessionId=`。均按 `user_key` 校验归属，越权返回 404。
- [x] 3.3 接入检索前追问改写
  - 做了什么：结合当前会话最近对话把追问改写成完整检索词，识别切换新话题并自动轻装上阵。
  - 结果：已完成。新增 `src/modules/qa/rewrite.ts` 的 `rewriteQuestion`（轻量模型、`max_tokens:150`、JSON 解析、失败回退原问题）；`service.ts` 在检索前调用并把 `newTopic` 用于省略历史。
- [x] 3.4 接入按会话异步滚动摘要
  - 做了什么：单个会话的旧对话超过窗口后在后台压缩为简短摘要并加密保存，长聊时上下文大小保持恒定。
  - 结果：已完成。新增 `src/modules/qa/summary.ts` 的 `summarizeTurns`（`SUMMARIZE_THRESHOLD=8`）；`service.ts` 在响应完成后异步生成下一条摘要并加密追加落库。

**阶段 4 · 流式接口与前端交互**

- [x] 4.1 问答接口支持会话绑定、流式与中断
  - 做了什么：跨库问答按会话续聊或自动建新会话，跨库与单文档问答均支持流式推送与断连中止。
  - 结果：已完成。`src/modules/qa/http.ts` 提供 `streamAnswer / SSE_HEADERS / wantsStream / sessionIdFrom`；`POST /api/query` 与 `POST /api/documents/[id]/query` 带 `Accept: text/event-stream` 时返回 `status / delta / done / error` 事件流，监听 `request.signal` 中止上游；默认保持 JSON 兼容，返回体与 `done` 均携带 `sessionId`。
- [x] 4.2 问答窗口接入历史会话列表与流式停止
  - 做了什么：悬浮窗新增历史会话抽屉、切换与删除，「新对话」改为新建会话，两处问答均支持逐字显示与停止生成。
  - 结果：已完成。`src/views/chat/qa-widget.tsx` 重写：历史会话抽屉（倒序、切换、删除带二次确认、首次展开恢复最近会话、「新对话」新建空白会话）、流式逐字渲染、生成期「停止」；`src/views/documents/qa-panel.tsx` 同步接入 SSE 流式渲染、阶段提示与停止，取消 30 秒硬超时。

**阶段 5 · 全面验证与文档同步**

- [x] 5.1 自动化测试与静态检查
  - 做了什么：补齐多会话隔离、密文读写、预算裁剪、权限过滤、原生取数、追问改写、摘要压缩与流式中断的单元测试。
  - 结果：已完成。`npm test`（258 passed / 79 skipped）、`npm run typecheck`、`npm run lint` 全部通过；并在真实测试库 `eap_v1_test` 跑通 `db/schema.test.ts`（38）、`db/chat.integration.test.ts`（5，覆盖多会话隔离、密文读写、级联删除、滚动摘要裁剪）与其余集成测试（36）。新增 `db/chat.integration.test.ts` 时发现并修复 `chat-repository.ts` 一处真实缺陷：消息密文解密时 AAD 误用消息主键作 `sessionId`（应为所属会话 id），导致 `recent()` 读取历史一律解密失败；已改为按消息所属会话绑定并补齐 `session_id` 读取列。已重写 / 补齐 `llm/api.test.ts`、`qa/tools.test.ts`、`agent/orchestrator.test.ts`、`qa/answer.test.ts`、`qa/service.test.ts`、`qa/http.test.ts`、`db/config.test.ts`、`app/api/chat/sessions/route.test.ts`、`db/schema.test.ts`、`views/documents/workspace.test.tsx` 等。
- [ ] 5.2 真实模型回归与成本对比
  - 做了什么：连开发库与真实模型跑多会话切换、多轮追问、长对话与撤权场景，核对延迟与用量变化。
  - 结果：部分完成。真实测试库 `eap_v1_test` 的库级回归（多会话隔离、密文读写、级联删除、滚动摘要、权限与落库约束）已随集成测试跑通；真实模型下的多轮追问、长对话与成本对比待办（需已授权的真实模型密钥环境）。
- [x] 5.3 同步架构与路线文档
  - 做了什么：把最终落地的多会话、加密记忆、上下文管理与流式方案更新到项目架构与路线说明中。
  - 结果：已完成。更新 `docs/architecture/qa-agent-architecture.md`、`docs/architecture/project-architecture.md`，`.env.example` 增补 `LLM_FAST_MODEL`。

---

## 涉及文件（预计）

- 迁移：`src/db/migrations/014_chat_sessions_and_summaries.sql`
- 仓储与配置：`src/db/chat-repository.ts`、`src/db/client.ts`、`src/db/config.ts`、`src/db/schema.test.ts`
- 大模型适配：`src/adapters/llm/types.ts`、`src/adapters/llm/api.ts`、`src/adapters/llm/api.test.ts`
- 问答与上下文模块：`src/modules/qa/chat-crypto.ts`（新增）、`src/modules/qa/context-budget.ts`（新增）、`src/modules/qa/rewrite.ts`（新增）、`src/modules/qa/summary.ts`（新增）、`src/modules/qa/llm.ts`、`src/modules/qa/policy.ts`、`src/modules/qa/answer.ts`、`src/modules/qa/service.ts`、`src/modules/qa/http.ts`、`src/modules/qa/tools.ts` 及对应测试
- 编排模块：`src/modules/agent/types.ts`、`src/modules/agent/orchestrator.ts`、`src/modules/agent/orchestrator.test.ts`
- 接口：`src/app/api/chat/sessions/route.ts`（新增）、`src/app/api/chat/sessions/[id]/route.ts`（新增）、`src/app/api/chat/messages/route.ts`、`src/app/api/query/route.ts`、`src/app/api/documents/[id]/query/route.ts` 及对应路由测试
- 前端：`src/views/chat/qa-widget.tsx`、`src/views/documents/qa-panel.tsx` 及对应组件测试
- 文档：`docs/architecture/qa-agent-architecture.md`、`docs/architecture/project-architecture.md`

## 关键待授权点

- 应用新迁移 `014_chat_sessions_and_summaries.sql` 到测试库 `eap_v1_test` 与开发库 `eap_v1_local`（含把存量消息回填到默认历史会话、增加密文列；执行阶段 3.1 前需单独确认）。

## 约束（不变）

- 集团终极目标与问答安全红线不变：检索前做权限过滤，未获准外发或 `restricted` 资料正文绝不进入外部模型上下文与摘要。
- 会话严格按登录用户隔离：读取列表、拉取消息、续聊与删除会话一律在服务端校验 `user_key`，越权一律拒绝。
- 数据库最小权限：`eap.chat_messages` 与 `eap.chat_summaries` 保持只追加（不授予 `eap_v1_app` `UPDATE`）；仅 `eap.chat_sessions` 为维护活跃时间与标题授予 `UPDATE`。
- 聊天密文隔离：复用 `DOCUMENT_ENCRYPTION_KEY`（AES-256-GCM），明文与密钥不进普通日志与审计日志。
- 审计事件不记录问题正文、回答明文、片段原文或任何密钥，仅记录脱敏计数与 Token 用量。
- 零外部重型依赖：Token 预算估算使用轻量内置逻辑，不引入原生/WASM 分词依赖；前端沿用现有 React 与 `components/ui`。
- 保持默认 JSON 问答接口与旧版拉取最近消息接口向后兼容，不破坏已有自动化回归。

## 已确认决策

1. 跨库聊天记忆保持服务端按登录用户持久化，升级为多会话模式（支持历史会话列表、切换续聊与单条删除，「新对话」改为新建会话而非清空旧记录）。
2. 单文档问答保持当前前端会话内追问，同步接入流式输出与停止生成。
3. 工具调用协议采用 OpenAI 原生 `tools / tool_calls / tool` 角色协议，取消文本标记重拼。
4. 追问改写与滚动摘要默认复用主模型 `DEEPSEEK_MODEL`，同时预留可选环境变量 `LLM_FAST_MODEL` 便于按需切轻量模型。
5. 会话标题、聊天消息正文与滚动摘要统一复用现有 `DOCUMENT_ENCRYPTION_KEY`（AES-256-GCM）加密落库，读取层平滑兼容存量明文消息。

## 执行约定

本文件仅为计划；由用户指定步骤后再执行，每步先失败测试、最小实现、通过后勾选 `- [ ]`。不提交 Git、不改全局数据库认证。

## 当前状态

- 全部 3 项核心设计取舍已确认并同步写入本计划。
- 阶段 1～4 与阶段 5.1、5.3 已完成并落地代码与文档；`npm test`、`npm run typecheck`、`npm run lint` 全部通过。
- 迁移 `014_chat_sessions_and_summaries.sql` 已应用到开发库 `eap_v1_local` 与测试库 `eap_v1_test`，真实库级集成测试（含多会话隔离与密文读写）全部通过。
- 期间从新增集成测试中发现并修复 `PgChat.recent()` 的解密 AAD 缺陷。
- 阶段 5.2 的真实模型部分待办，需在已授权的真实模型密钥环境执行。
