# Enterprise Agent Platform

## 项目终极目标

**建设面向集团公司约 4,000 名员工的企业级 Agent 平台，在统一入口提供企业知识库问答和受授权的实时业务查询。**

- **知识库问答**：员工只能检索有权访问、当前有效的集团知识，答案能回到原文及其版本、章节或页码。
- **实时业务查询**：通过受控只读工具查询权威业务系统，在员工授权范围内返回结果并注明来源与查询时间。涉及制度和业务状态的问题，答案区分制度依据和业务事实。

约 4,000 人指目标覆盖范围，不是并发指标。阶段范围、技术选型和交付顺序可以按验证结果调整，但不能取代或缩减终极目标。

![集团企业 Agent 平台目标架构：知识问答与实时业务查询双链路](docs/architecture/group-agent-target-architecture.svg)

## 当前实现

截至 2026-12-31，项目是本机运行的企业 Agent 平台原型：资料库问答链路已接通企业身份、部门授权与多会话问答。支持企业登录（隔离测试身份源或飞书 OAuth）、平台与部门两级权限、按部门的资料发布与撤权、逐份「批准外发到外部大模型」、带定位出处的单份与跨资料库问答、服务端加密保存的多会话聊天记忆、SSE 流式作答与停止生成，以及 PDF（原版式）、Word（DOCX，按标题/段落）、Markdown（按标题分节）、纯文本（按行）与 Excel（按工作表/单元格范围）的解析与逐块正文预览。业务侧已实现**登记式只读业务接入**：管理员可登记并启停只读业务服务、规定允许的查询与可展示字段，员工提问时平台只调用其有权使用的服务并把员工身份一并传给源端，由源端按其权限返回；随附模拟 OA 报销服务（`/api/mock-oa`，合成数据）用于打通链路。

尚未实现：权威知识源的版本/删除同步、面向正式业务系统的只读接入（当前仅有合成数据示例）、OCR、自动备份与密钥轮换。集团身份面向约 4,000 人属目标态；上图是目标架构，不是生产验收结果。

## 文档导航

- [系统架构、数据表与 API](docs/architecture/overview.md)
- [技术选型与取舍](docs/architecture/evolution-plan.md)
- [当前页面交互与数据流](docs/architecture/project-architecture.md)
- [集团目标架构图（SVG）](docs/architecture/group-agent-target-architecture.svg)
- [早期阶段架构图（历史稿）](docs/architecture/project-architecture.png)
- [统一问答编排、工具与边界](docs/architecture/qa-agent-architecture.md)
- [分块、索引与排障](docs/architecture/document-chunking.md)
- [功能交付状态与历史计划](docs/plans/iteration-roadmap.md)
- [协作规范](agent.md)

## 本地运行

以下命令在仓库根目录执行，当前运行脚本面向本机 macOS。使用已有 nvm 和 Node 24.11.0，不修改全局默认版本：

```bash
nvm use
corepack pnpm install --frozen-lockfile
corepack pnpm dev
```

`corepack pnpm` 使用 `package.json` 指定的 pnpm 10.10.0；已有该版本的 `pnpm` 时可直接使用。缺少 Node 时先确认安装范围，不自动升级其他环境。

打开 `http://127.0.0.1:3000`。未登录访问任意页面会跳转到 `/login`，登录后进入资料库首页；未配置时显示「本地保存尚未配置」。服务仅监听回环地址，不用于远程访问；按 `Ctrl+C` 停止。开发环境默认使用隔离测试身份源（`AUTH_PROVIDER=mock`），无需外部凭据即可登录并模拟平台管理员、部门管理员与员工。

要启用真实保存、身份与问答，请在 Git 忽略的 `.env.local` 中按 [`.env.example`](.env.example) 配置：

| 配置 | 用途 |
| --- | --- |
| `DATABASE_URL` | 本机 `eap_v1_local` 或 `eap_v1_test`，使用最小权限应用账号 |
| `DOCUMENT_ENCRYPTION_KEY` | 64 位十六进制字符；与数据分开保管，不入 Git。同时用于资料正文与聊天记忆加密 |
| `DOCUMENT_STORAGE_DIR` | 仓库外绝对路径，默认 `~/.local/share/enterprise-agent-platform/documents/` |
| `AUTH_PROVIDER` | `mock`（默认，仅非生产）或 `feishu`；生产构建禁用 `mock` |
| `AUTH_ORG_REFRESH_SECONDS` / `AUTH_SESSION_TTL_SECONDS` | 组织信息复核窗口（默认 300 秒）与会话有效期（默认 8 小时） |
| `FEISHU_*` | `AUTH_PROVIDER=feishu` 时的应用凭据与回调；`FEISHU_APP_ID` / `FEISHU_APP_SECRET` 不入 Git |
| `EMBEDDING_*` | 默认本机 BGE 512 维；可配置模型下载镜像和缓存，或显式切到外部 API |
| `DEEPSEEK_*` | OpenAI 兼容作答端点，默认 DeepSeek `deepseek-chat`；不设密钥就不调用作答模型 |
| `LLM_FAST_MODEL` | 可选轻量模型，用于追问改写与滚动摘要；留空回落到 `DEEPSEEK_MODEL` |

数据库不会自动建库或迁移。首次配置需事先准备项目专用库、应用角色 `eap_v1_app`、独立迁移角色，以及服务端可用的 `pg_trgm` 和 `vector` 扩展。经明确授权后，用独立 `DATABASE_MIGRATION_URL` 和 `ALLOW_DATABASE_MIGRATION=yes` 运行 `node src/db/migrate.mjs`；脚本读取进程环境，不自动加载 `.env.local`。迁移以 [SQL 文件](src/db/migrations/)为准，顺序执行 `001` 至 `016`，不要复用应用账号执行迁移或改写已应用文件。

仅用获准的非敏感资料演示。有历史记录的本机 PostgreSQL `trust` 配置不验证密码；不要把回环监听、隔离测试身份源和应用层 ACL 当作生产认证。开启外部模型前，先确认问题、历史、元数据和正文片段的外发授权。

类型检查、代码检查和单次测试：

```bash
corepack pnpm typecheck
corepack pnpm lint
corepack pnpm test
```

默认测试会跳过需要真实数据库的用例。经授权可设置 `EAP_TEST_MIGRATION_URL` 和 `EAP_TEST_APP_URL` 运行数据库集成测试；两者必须指向本机专用 `eap_v1_test`，不可使用开发库或生产库。

生产运行（先停止开发服务，避免占用同一端口）：

```bash
corepack pnpm build
corepack pnpm start
```

生产模式仍访问 `http://127.0.0.1:3000`，按 `Ctrl+C` 停止。`typecheck` 会生成框架类型后运行 `tsc --noEmit`，不要求先构建；生成的 `next-env.d.ts`、`.next/` 不提交。

## 登录与权限

- 身份来自企业身份源（非生产默认隔离测试身份源 `mock`，可切飞书 OAuth）。服务端在 HttpOnly Cookie 中维护可撤销会话；调岗、离职或组织缓存过期且无法复核时，会话即时失效。未登录访问任意页面跳转 `/login`。
- 平台职责分三层：平台管理员统一配置员工上传权限、任命部门管理员并决定是否下放「可分配下属上传权限」；部门管理员管理本人及所辖部门（含子部门）下属已发布给部门的资料；获得下放权限后可在所辖部门内分配下属上传权限。
- 上传默认关闭，仅已配置上传权限的员工可上传，且上传件默认私有。本人可将资料「发布给部门」，发布后本部门同事只读可见（可预览、下载、问答，不可转授、修改或删除）；部门管理员可管理并撤权。
- 权限判定顺序为「有效企业身份 → 平台角色允许该动作 → 组织和文档授权允许访问」。列表、下载、解析、检索、引用与工具调用均执行此判定，无权资料一律返回 `404`。
- 「批准外发到外部大模型」是每份资料上的独立开关，可在资料列表的「更多」菜单切换，与共享范围解耦。密级为 `restricted` 或解析失败/无正文的资料禁止开启。

## 资料解析与预览

在资料列表或预览中手动开始解析。网页只负责入队，需在另一个终端运行后台：

```bash
nvm use
corepack pnpm parse:worker
```

后台与网页可共用同一份本机配置。单份资料（PDF / DOCX / Markdown / 纯文本 / Excel）上传上限 100 MiB、解析上限 5000 块（PDF 按页，DOCX 与 Markdown 按标题 / 段落，纯文本按行，Excel 按工作表 / 单元格范围）；无 OCR，扫描件可能只能预览原 PDF。列表和预览会显示解析状态、进度或失败原因。正文发布后才建索引，所以看到解析完成，不等于已经可以按正文检索。

## 资料问答（检索增强）

- 全站右下角悬浮窗提供跨库提问；资料预览中针对当前资料提问。清单可以包含尚未解析的可见资料，正文召回只能使用已写入的分块。点引用可以打开资料并定位到对应页 / 块。
- 跨库提问升级为**多会话**：会话标题、消息与滚动摘要统一加密保存到服务端，刷新、关窗重开、切页都会恢复；窗口内可查看历史会话列表、切换续聊、新建空白会话或删除单条会话。单份资料提问的历史仍保存在组件内存中，页面重载不恢复。
- 两个入口都先取清单和相关片段。配置作答模型时归纳回答（L1），需要时最多再调用两轮只读取数工具；未配置时返回清单与可用片段（L0）。已配置模型调用失败返回 `503 llm_failed`，不会自动切 L0。
- 作答以 SSE 流式逐字返回，生成期间可「停止」中断；检索前用轻量模型改写含代词的追问并判断是否切换话题。
- 外发按资料逐份判定：获准外发（`external_allowed = true` 且非 `restricted`）的正文照常交给模型；未获准外发资料的正文一律不外发，命中的片段改为本地展示并给出打开资料的链接，仅其元数据随清单外发。发往模型前还会二次过滤历史，撤权资料的旧对话内容不再外发。
- Embedding 失败时可用关键词检索；整个分块写入失败时，正文仍可预览，但这次索引不会生效。首次使用默认本机模型可能需要联网下载，可预置缓存。
