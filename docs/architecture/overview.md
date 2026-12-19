# 企业 Agent 平台 · 当前实现

更新日期：2026-12-15。本文描述仓库实现，不代表迁移已应用到任意环境，也不代替用户验收。

## 模块职责

| 层 | 代码 | 职责 |
| --- | --- | --- |
| 页面与接口 | [`src/app`](../../src/app)、[`src/views/documents`](../../src/views/documents) | 资料库、预览与问答；本机同源校验、输入解析和 HTTP 错误映射 |
| 文档 | [`src/modules/documents`](../../src/modules/documents) | 上传、原件读取、删除、受控类型标注 |
| 解析 | [`src/modules/parsing`](../../src/modules/parsing) | 手动入队、查询任务与逐页正文；独立 worker 负责解析、打标和索引 |
| 问答 | [`src/modules/agent`](../../src/modules/agent)、[`src/modules/qa`](../../src/modules/qa) | 统一编排、混合召回、只读取数工具、作答口径与评测 |
| 持久层与适配器 | [`src/db`](../../src/db)、[`src/adapters`](../../src/adapters) | 参数化 SQL、迁移、本地文件、PDF.js、Embedding 和 LLM |

## 三条数据流

1. **上传与删除**：服务端校验 PDF，按原始字节计算 SHA-256，仓库外 AES-256-GCM 加密保存；同一所有者按哈希去重。文档、初始 ACL 和上传审计同事务提交。删除先标记不可读、取消任务并清理派生数据，提交后移除原文件；文件清理失败可重试，文件系统与数据库不是同一个原子事务。
2. **解析与索引**：网页手动入队；独立 worker 串行领任务，使用 90 秒租约和执行令牌防止过期写回。可终止 PDF.js 子进程提取文字层，逐页密文与完成状态同事务发布，然后按文件名尝试分类、按页分块建立索引。解析上限 200 页、单次 60 秒、正文总量 5 MiB、子进程 V8 堆 256 MiB；V8 限制不是操作系统沙箱。
3. **问答**：按所属人、ACL、文档状态和请求范围读取清单与正文候选。关键词和向量各取候选，经 RRF 与词元覆盖率重排，再交给统一编排。问答可以看见未解析资料的元数据，但正文问答依赖分块；详见[问答架构](qa-agent-architecture.md)。

## 表与迁移

| 表 | 用途 | 对应迁移 |
| --- | --- | --- |
| `eap.documents` | 原件元数据、SHA-256、`stored/deleted`、清理标志、资料类型 | `001`、`006`、`009` |
| `eap.document_acl` | 显式可读权限 | `001` |
| `eap.audit_events` | 追加上传、删除、问答事件；问答 `capability` 与计数 `metrics` | `001`、`004`、`008`、`010` |
| `eap.document_parse_jobs` | 每份资料一条任务、租约、页数、进度、失败码 | `002`、`005`、`007` |
| `eap.document_pages` | 页码、正文密文与提取状态 | `002` |
| `eap.document_chunks` | 按页分块、密文、明文检索列与可空 512 维向量 | `003` |
| `eap_meta.migrations` | 已应用迁移及校验和，由迁移脚本维护 | 不属于业务表 |

解析状态为 `queued`、`running`、`succeeded`、`partial`、`no_text`、`failed`、`cancelled`；尚未解析的资料列表状态为空。失败码为 `invalid_pdf`、`password_required`、`limit_exceeded`、`timeout`、`worker_failed` 和 `storage_failed`。`total_pages` 数据库允许记录到 100,000，用于展示超限文件的实际页数，不代表解析限额提高。详见 [SQL 迁移](../../src/db/migrations/)。

## HTTP 接口

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/documents` | 列出可见资料、类型和解析摘要 |
| `POST /api/documents` | 上传 PDF 字节流，使用 `application/pdf` 和编码后的 `X-File-Name` |
| `PATCH /api/documents/[id]` | 以 JSON `{ documentType }` 修改资料类型，取值使用[受控词表](../../src/modules/documents/taxonomy.ts) |
| `DELETE /api/documents/[id]` | 删除、清理，或重试待清理文件 |
| `POST /api/documents/[id]/publish` | 以 JSON `{ departmentId, classification, externalAllowed }` 发布给部门 |
| `POST /api/documents/[id]/revoke` | 撤回部门共享，恢复为私有 |
| `POST /api/documents/[id]/external` | 以 JSON `{ externalAllowed }` 独立切换外发许可，不改变共享范围 |
| `GET /api/documents/[id]/file` | 读取原 PDF；供下载与 canvas 预览 |
| `GET` / `POST /api/documents/[id]/parse` | 查询解析任务 / 入队或重试 |
| `GET /api/documents/[id]/pages/[page]` | 读取解密后的单页正文 |
| `POST /api/query` | 在可见资料范围内提问 |
| `POST /api/documents/[id]/query` | 只针对指定资料提问 |
| `GET /api/pdf-assets/[...asset]` | 提供白名单内的本地 PDF.js 资源 |

## 安全与运行边界

- 固定本机身份 `local-demo` 不是用户登录；本机同源校验失败返回 `403`，资源不存在或不可读返回 `404`。应用账号与迁移账号分开，不把应用层 ACL 当多租户隔离。
- PDF、逐页正文和引用用分块密文采用 AES-256-GCM，但 `search_text` 明文及向量也落库，不能声称数据库中没有正文。数据库访问和备份都要按正文敏感级别控制。
- 开启外部 LLM 或外部 Embedding 可能发送问题、历史、元数据或正文片段。外发按资料逐份审批：获准外发（`external_allowed = true` 且非 `restricted`）的资料正文照常交给模型归纳；未获准外发的资料正文一律不外发，命中的片段在本地展示并给出打开资料的链接，仅其元数据（文件名 / 页数 / 解析状态）随清单外发并标注「未获准外发」。范围内只要有至少一份获准资料即启用模型，全都不获准才整次降级为本地切片匹配；解析失败或未提取到正文的资料因没有正文可外发，不参与该判定。外发许可可在资料列表的「更多」菜单中独立切换，无需改变共享范围。
- 当前没有 OCR、企业登录、对外 MCP 接入、写入型业务工具、自动备份或密钥轮换。运行见 [README](../../README.md)，已交付和验证范围见[功能交付路线](../plans/iteration-roadmap.md)。
