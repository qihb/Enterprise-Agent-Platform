# 企业 Agent 平台 · 当前实现

更新日期：2026-12-31。本文描述仓库实现，不代表迁移已应用到任意环境，也不代替用户验收。

## 模块职责

| 层 | 代码 | 职责 |
| --- | --- | --- |
| 页面与接口 | [`src/app`](../../src/app)、[`src/views`](../../src/views) | 登录、权限配置、资料库、预览，以及全站悬浮问答窗与单文档问答面板；本机同源校验、输入解析和 HTTP 错误映射 |
| 身份与授权 | [`src/modules/auth`](../../src/modules/auth)、[`src/app/api/auth`](../../src/app/api/auth)、[`src/app/api/admin`](../../src/app/api/admin)、[`src/views/auth`](../../src/views/auth) | 企业身份源适配（隔离测试身份源 / 飞书 OAuth）、可撤销会话、平台与部门角色、上传权限分级下放、页面门禁与实时授权判定 |
| 文档 | [`src/modules/documents`](../../src/modules/documents) | 上传、原件读取、删除、受控类型标注、按部门发布 / 撤权、逐份外发开关 |
| 解析 | [`src/modules/parsing`](../../src/modules/parsing) | 手动入队、查询任务与逐块正文；独立 worker 负责解析、打标和索引 |
| 问答 | [`src/modules/agent`](../../src/modules/agent)、[`src/modules/qa`](../../src/modules/qa) | 统一编排、混合召回、只读取数工具、作答口径、多会话加密记忆、追问改写、滚动摘要、SSE 流式与评测 |
| 业务只读接入 | [`src/modules/business`](../../src/modules/business)、[`src/adapters/mcp`](../../src/adapters/mcp) | 只读业务服务登记 / 启停 / 契约校验、服务级授权、一次性员工身份凭证、服务访问凭证（加密存储与取数注入）、MCP 只读取数与字段裁剪 |
| 持久层与适配器 | [`src/db`](../../src/db)、[`src/adapters`](../../src/adapters) | 参数化 SQL、迁移、本地文件、PDF.js / mammoth 解析、Embedding 和 LLM |

## 五条数据流

1. **身份与会话**：请求从 HttpOnly Cookie `eap_session` 解析令牌，经 [`AuthService`](../../src/modules/auth/service.ts) 做数据库级校验（会话哈希、未撤销、未过期、组织信息在刷新窗口内）。组织缓存过期时向当前 `IdentityProvider` 复核在职状态与部门树，停用或核验失败立即撤销会话并返回 `401`。统一判定顺序为「有效企业身份 → 平台角色允许该动作 → 组织和文档授权允许访问」，列表、下载、解析、检索、引用与工具调用都执行该判定。
2. **上传、发布与删除**：服务端按扩展名、MIME 与文件头校验格式（PDF / DOCX / Markdown / 纯文本 / Excel），按原始字节计算 SHA-256，仓库外 AES-256-GCM 加密保存；同一所有者按哈希去重。文档、初始 ACL 和上传审计同事务提交。上传默认私有（`share_scope = private`）；发布给部门（`department`）后本部门同事只读可见、部门管理员可管理，撤权恢复为私有。删除先标记不可读、取消任务并清理派生数据，提交后移除原文件；文件系统与数据库不是同一个原子事务。
3. **解析与索引**：网页手动入队；独立 worker 串行领任务，使用 90 秒租约和执行令牌防止过期写回。按 `source_type` 分流：PDF 用可终止的 PDF.js 子进程提取文字层（页即块），DOCX 用 mammoth 子进程按标题 / 段落成块，Markdown 按标题分节，纯文本按行，Excel 按工作表 / 单元格范围成块；逐块密文与完成状态同事务发布，然后按文件名尝试分类、按块分块建立索引。解析上限 5000 块、单次 60 秒、正文总量 5 MiB、子进程 V8 堆 256 MiB；V8 限制不是操作系统沙箱。
4. **问答与记忆**：按会话用户、ACL 与文档状态读取清单与正文候选，关键词和向量各取候选，经 RRF 与词元覆盖率重排后交给统一编排；检索前用轻量模型改写追问并判断话题切换。作答结束后把本轮问答加密写入会话记忆并刷新会话活跃时间，未压缩消息超过阈值时异步生成滚动摘要；发往模型前按当前外发权限二次过滤历史，撤权资料的旧对话内容不再外发。详见[问答架构](qa-agent-architecture.md)。
5. **业务只读取数**：提问时按当前员工身份取出「本人或所辖部门且服务已启用」的可用操作，只把这些只读操作声明给模型；模型发起调用后，服务端按契约校验参数（缺必填先追问），用独立密钥为当前员工签发一次性身份凭证、并按需解密该服务的访问凭证（如 Apifox Bearer 令牌），一并随请求头发给源端，源端按自己权限返回后平台只保留契约允许展示的字段。未标「允许外发」的结果只出结构化卡片、不进模型上下文；本轮涉及的服务编号随问答落库，服务停用或撤权后旧轮次正文不再随历史外发，审计只记服务标识 / 操作 / 结果码 / 耗时。访问凭证用独立主密钥（`MCP_CREDENTIAL_KEY`）加密落库，密钥留空即拒绝凭证，页面只回显末 4 位提示、不回显明文。

## 表与迁移

| 表 | 用途 | 对应迁移 |
| --- | --- | --- |
| `eap.documents` | 原件元数据、SHA-256、`stored/deleted`、清理标志、资料类型、共享范围与发布留痕（`share_scope` / `department_id` / `published_by` / `published_at`）、密级与外发许可 | `001`、`006`、`009`、`011`、`016` |
| `eap.document_acl` | 用户或部门主体的显式可读权限与撤权（`subject_type` / `revoked_at`） | `001`、`011` |
| `eap.audit_events` | 追加上传、删除、问答、发布撤权、登录退出、权限变更、越权与外发拦截事件，以及业务服务登记 / 变更 / 停用 / 取数；问答 `capability` 与计数 `metrics` | `001`、`004`、`008`、`010`、`011`、`012`、`017` |
| `eap.document_parse_jobs` | 每份资料一条任务、租约、块数、进度、失败码 | `002`、`005`、`007`、`015` |
| `eap.document_blocks` | 块序号 + 定位符（页 / 标题 / 段 / 行 / 工作表）、正文密文与提取状态 | `002`、`015`、`016` |
| `eap.document_chunks` | 按块分块、密文、明文检索列与可空 512 维向量 | `003`、`015` |
| `eap.auth_sessions` | 可撤销会话哈希、身份、部门链、组织核验时间与有效期 | `011` |
| `eap.user_platform_roles` | 平台管理员 / 部门管理员职责、管辖部门与「可分配下属上传权限」开关 | `011` |
| `eap.upload_permissions` | 员工上传许可（`can_upload`，默认关闭） | `011` |
| `eap.chat_sessions` | 多会话（加密标题 `title_cipher`、活跃时间），按最近活跃倒序 | `014` |
| `eap.chat_messages` | 按会话的聊天消息（密文 `content_cipher`，兼容存量明文行），严格只追加；`service_ids` 记录该轮涉及的业务服务编号 | `013`、`014`、`017` |
| `eap.chat_summaries` | 按会话隔离的滚动摘要（密文 `summary_cipher`），只追加、不更新 | `014` |
| `eap.business_mcp_services` | 只读业务服务登记（名称、地址、`streamable_http`、启用 / 停用、登记人）与服务访问凭证（加密密文 `credential_cipher`、回显提示 `credential_hint`，可空且成对出现） | `017`、`018` |
| `eap.business_mcp_operations` | 服务接口契约（远端操作名、参数白名单 / 必填、可展示字段、是否允许外发、超时、只读） | `017` |
| `eap.business_mcp_grants` | 服务级授权（用户 / 部门主体、可用开关、撤权时间） | `017` |
| `eap_meta.migrations` | 已应用迁移及校验和，由迁移脚本维护 | 不属于业务表 |

解析状态为 `queued`、`running`、`succeeded`、`partial`、`no_text`、`failed`、`cancelled`；尚未解析的资料列表状态为空。失败码为 `invalid_pdf`、`password_required`、`limit_exceeded`、`timeout`、`worker_failed` 和 `storage_failed`。`total_pages` 数据库允许记录到 100,000，用于展示超限文件的实际页数，不代表解析限额提高。详见 [SQL 迁移](../../src/db/migrations/)。

## HTTP 接口

身份与权限：

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/auth/me` | 返回当前登录员工、所在部门、可上传与平台 / 部门角色 |
| `GET /api/auth/login`、`GET /api/auth/callback` | 飞书 OAuth 登录跳转与回调建会话（`AUTH_PROVIDER=feishu` 时启用） |
| `POST /api/auth/logout` | 撤销当前服务端会话并清除 Cookie |
| `POST /api/auth/mock/login`、`POST /api/auth/mock/org-state` | 隔离测试身份源专用：切换测试账号、模拟调岗或停用（仅非生产且 `AUTH_PROVIDER=mock` 注册） |
| `GET /api/admin/permissions` | 查询管辖范围内的成员权限列表 |
| `PATCH /api/admin/upload-permissions/[userKey]` | 开通或关闭指定员工的上传权限 |
| `PATCH /api/admin/dept-admins/[userKey]` | 配置或撤销部门管理员、管辖部门与「可分配下属上传权限」开关 |

资料库与解析：

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/documents` | 列出可见资料（支持 `scope=mine\|department\|all`）、类型、共享范围、解析摘要与操作权标记 |
| `POST /api/documents` | 上传 PDF / DOCX / Markdown / 纯文本 / Excel 字节流（需 `can_upload`），使用对应 MIME 和编码后的 `X-File-Name` |
| `PATCH /api/documents/[id]` | 以 JSON `{ documentType }` 修改资料类型，取值使用[受控词表](../../src/modules/documents/taxonomy.ts) |
| `DELETE /api/documents/[id]` | 删除、清理，或重试待清理文件 |
| `POST /api/documents/[id]/publish` | 以 JSON `{ departmentId, classification }` 发布给部门（兼容可选 `externalAllowed`） |
| `POST /api/documents/[id]/revoke` | 撤回部门共享，恢复为私有 |
| `POST /api/documents/[id]/external` | 以 JSON `{ externalAllowed }` 独立切换外发许可，不改变共享范围 |
| `GET /api/documents/[id]/file` | 读取原文件；供下载与 canvas 预览 |
| `GET` / `POST /api/documents/[id]/parse` | 查询解析任务 / 入队或重试 |
| `GET /api/documents/[id]/pages/[page]` | 读取解密后的单块正文（路径沿用 `page`，入参为块序号） |
| `GET /api/pdf-assets/[...asset]` | 提供白名单内的本地 PDF.js 资源 |

问答与会话：

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/query` | 跨库提问；JSON 体 `{ question, sessionId? }`，`Accept: text/event-stream` 时返回 SSE，返回体与 `done` 携带实际 `sessionId`，并含本轮业务只读取数结果与「是否已外发」标记 |
| `POST /api/documents/[id]/query` | 只针对指定资料提问，同样支持 SSE 流式与客户端中止 |
| `GET /api/chat/sessions` | 返回当前用户最近会话列表（服务端解密标题，按最近活跃倒序） |
| `POST /api/chat/sessions` | 为当前用户新建空白会话 |
| `DELETE /api/chat/sessions/[id]` | 删除当前用户指定的单条会话（级联删除其消息与摘要） |
| `GET /api/chat/messages` | 按 `?sessionId=` 读取指定会话消息（不传为最近活跃会话），用于窗口恢复 |
| `DELETE /api/chat/messages` | 按 `?sessionId=` 清空指定会话（不传为最近活跃会话） |

业务服务（只读）：

| 方法与路径 | 用途 |
| --- | --- |
| `GET` / `POST /api/admin/mcp-services` | 平台管理员列出 / 登记只读业务服务与接口契约（登记后默认停用） |
| `PATCH /api/admin/mcp-services/[id]` | 启用 / 停用 / 修改契约 |
| `PUT /api/admin/mcp-services/[id]/grants/[userKey]` | 配置或撤销某员工 / 部门对该服务的使用授权 |
| `GET` / `POST` / `DELETE /api/mock-oa` | 应用内模拟 OA 报销只读服务（全部合成数据，用于验收，不接真实报销数据），按员工凭证判定可见性 |

## 安全与运行边界

- 身份来自服务端可撤销会话，不再使用固定本机身份；本机同源校验失败返回 `403`，未登录返回 `401`，资源不存在或无权访问统一返回 `404`，避免泄露资源存在性。应用账号与迁移账号分开，不把应用层 ACL 当多租户隔离。
- 隔离测试身份源仅在非生产环境显式配置时启用；生产构建或未显式开启时绝不注册测试接口。本机 PostgreSQL `trust` 配置不验证密码，不把回环监听、测试身份源和应用层 ACL 当作生产认证。
- 各格式资料正文（PDF / DOCX / Markdown / 纯文本 / Excel）、逐块正文、引用分块与聊天记忆均采用 AES-256-GCM 认证加密（正文与聊天复用 `DOCUMENT_ENCRYPTION_KEY`，聊天 AAD 绑定 `user_key + session_id + id`），但 `search_text` 明文及向量也落库，不能声称数据库中没有正文。数据库访问和备份都要按正文敏感级别控制。
- 开启外部 LLM 或外部 Embedding 可能发送问题、历史、元数据或正文片段。外发按资料逐份审批：获准外发（`external_allowed = true` 且非 `restricted`）的资料正文照常交给模型归纳；未获准外发的资料正文一律不外发，命中的片段在本地展示并给出打开资料的链接，仅其元数据（文件名 / 页数 / 解析状态）随清单外发并标注「未获准外发」。范围内只要有至少一份获准资料即启用模型，全都不获准才整次降级为本地切片匹配；解析失败或未提取到正文的资料因没有正文可外发，不参与该判定。发往模型前还会二次过滤历史，剔除引用当前受限或未获准外发资料的旧轮次正文。
- 审计只记录操作者、范围、能力、结果码、Token 用量与计数，不记录问题、答案、片段或凭据明文；聊天正文与滚动摘要单独加密落库，读取层兼容存量明文行。业务取数审计同样只记服务标识 / 操作 / 结果码 / 耗时，不落业务正文。
- 业务系统只读接入：管理员登记并启停只读业务服务与接口契约，员工提问时平台只调用其有权使用的服务，并以服务端签发的短时一次性凭证（HMAC 签名，密钥独立环境变量）把员工身份交给源端，由源端按其权限返回，平台不代其过滤、不拿高权限账号取全量；无权与不存在统一返回「未查到可展示记录」，未标「允许外发」的结果只出结构化卡片、不进模型上下文，服务停用或撤权后历史轮次正文不再随新提问外发。业务正文不落库、不进知识索引。
- 当前没有 OCR、权威知识源同步、对外提供的 MCP 服务、写入型业务工具、自动备份或密钥轮换。运行见 [README](../../README.md)，已交付和验证范围见[功能交付路线](../plans/iteration-roadmap.md)。
