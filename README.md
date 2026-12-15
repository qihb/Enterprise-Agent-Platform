# Enterprise Agent Platform

## 项目终极目标

**建设面向集团公司约 4,000 名员工的企业级 Agent 平台，在统一入口提供企业知识库问答和受授权的实时业务查询。**

- **知识库问答**：员工只能检索有权访问、当前有效的集团知识，答案能回到原文及其版本、章节或页码。
- **实时业务查询**：通过受控只读工具查询权威业务系统，在员工授权范围内返回结果并注明来源与查询时间。涉及制度和业务状态的问题，答案区分制度依据和业务事实。

约 4,000 人指目标覆盖范围，不是并发指标。阶段范围、技术选型和交付顺序可以按验证结果调整，但不能取代或缩减终极目标。

![集团企业 Agent 平台目标架构：知识问答与实时业务查询双链路](docs/architecture/group-agent-target-architecture.svg)

## 当前实现

截至 2026-12-15，项目是本机单用户 PDF 资料库与只读资料问答原型。支持上传、解析进度与失败原因、原 PDF 和逐页正文对照、资料分类，以及带页码出处的单份和跨资料库问答。集团身份与组织隔离、权威知识源同步和实时业务系统接入尚未实现；上图是目标态，不是生产验收结果。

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

打开 `http://127.0.0.1:3000`。首页是资料库，未配置时显示“本地保存尚未配置”；选择文件不会假称已保存。“重新检查”会请求真实接口并显示实际结果。服务仅监听回环地址，不用于远程访问；按 `Ctrl+C` 停止。

要启用真实保存和问答，请在 Git 忽略的 `.env.local` 中按 [`.env.example`](.env.example) 配置：

| 配置 | 用途 |
| --- | --- |
| `DATABASE_URL` | 本机 `eap_v1_local` 或 `eap_v1_test`，使用最小权限应用账号 |
| `DOCUMENT_ENCRYPTION_KEY` | 64 位十六进制字符；与数据分开保管，不入 Git |
| `DOCUMENT_STORAGE_DIR` | 仓库外绝对路径，默认 `~/.local/share/enterprise-agent-platform/documents/` |
| `EMBEDDING_*` | 默认本机 BGE 512 维；可配置模型下载镜像和缓存，或显式切到外部 API |
| `DEEPSEEK_*` | OpenAI 兼容作答端点，默认 DeepSeek `deepseek-chat`；不设密钥就不调用作答模型 |

数据库不会自动建库或迁移。首次配置需事先准备项目专用库、应用角色 `eap_v1_app`、独立迁移角色，以及服务端可用的 `pg_trgm` 和 `vector` 扩展。经明确授权后，用独立 `DATABASE_MIGRATION_URL` 和 `ALLOW_DATABASE_MIGRATION=yes` 运行 `node src/db/migrate.mjs`；脚本读取进程环境，不自动加载 `.env.local`。迁移以 [SQL 文件](src/db/migrations/)为准，不要复用应用账号执行迁移或改写已应用文件。

仅用获准的非敏感资料演示。有历史记录的本机 PostgreSQL `trust` 配置不验证密码；不要把回环监听、固定身份和应用层 ACL 当作生产认证。开启外部模型前，先确认问题、历史、元数据和正文片段的外发授权。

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

## PDF 解析与预览

在资料列表或预览中手动开始解析。网页只负责入队，需在另一个终端运行后台：

```bash
nvm use
corepack pnpm parse:worker
```

后台与网页可共用同一份本机配置。单份 PDF 上传上限 100 MiB、解析上限 200 页；无 OCR，扫描件可能只能预览原 PDF。列表和预览会显示解析状态、进度或失败原因。正文发布后才建索引，所以看到解析完成，不等于已经可以按正文检索。

## 资料问答（检索增强）

- 首页跨库提问；预览中针对当前资料提问。清单可以包含尚未解析的可见资料，正文召回只能使用已写入的分块。点引用可以打开资料并定位页码。
- 两个入口都先取清单和相关片段。配置作答模型时归纳回答（L1），需要时最多再调用两次只读取数工具；未配置时返回清单与可用片段（L0）。已配置模型调用失败返回 `503 llm_failed`，不会自动切 L0。
- Embedding 失败时可用关键词检索；整个分块写入失败时，正文仍可预览，但这次索引不会生效。首次使用默认本机模型可能需要联网下载，可预置缓存。
