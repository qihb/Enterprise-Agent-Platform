# 接入 Apifox MCP（凭证透传） · 落地计划

**一句话**：管理员登记 Apifox 的 MCP 地址并填入访问令牌后，员工提问时平台就能只读查到 Apifox 项目里的接口文档资料。

---

## 1. 需求描述

让平台能接入新版 Apifox MCP，把「接口文档」作为一类只读业务服务登记进来。

- 管理员能登记 Apifox 的 MCP 地址，并填入访问令牌；令牌加密保存，页面只显示"已配置"。
- 员工提问时，平台按登记好的只读契约去查接口文档，结果照旧只展示允许的字段、只读、不外发就不进模型。
- 本阶段先打通"能带凭证取到数"，工具清单与字段以实测为准。

## 2. 现状

已有登记式只读业务接入，但缺"自定义凭证"这一环。

- 传输只支持 `streamable_http`（`src/modules/business/types.ts`），正好匹配新版 Apifox MCP，无需新增传输类型。
- 登记只有"服务地址"一个字段，**没有自定义请求头 / 令牌入口**，无法把 Apifox 的 Bearer 令牌传过去。
- 只读客户端固定只额外带平台自签的 `x-eap-identity`（`src/adapters/mcp/client.ts`），Apifox 不认它。
- 契约要手工填：平台不做 `tools/list` 发现，操作名 / 参数 / 字段都得先查清再登记。

## 3. 改动方式

- [x] 在现有功能上修改：服务登记表结构、管理表单、只读客户端、取数服务层。
- [x] 开发新功能：服务访问凭证（加密存储 + 取数时注入）。
- [x] 远端工具探测导入：**不纳入本期**（用户已确认，避免引入真实出网调用）。

## 4. 后端设计

### 4.1 表结构和字段改动

- 新增字段：`eap.business_mcp_services.credential_cipher`（bytea，加密后的凭证，可空）。
- 新增字段：`eap.business_mcp_services.credential_hint`（text，回显提示如 `Bearer ****a1b2`，不含明文，可空）。
- 新增迁移：`018_business_mcp_credentials.sql`；两列可空，空的表示"无凭证"，不影响已有 mock OA。
- 凭证属密钥，必须加密存储；沿用文档加密那套 AES-256-GCM + HKDF 子密钥 + AAD 写法，用独立派生标识。
- 不改契约表与授权表。

### 4.2 逻辑流程

1. 管理员登记服务时，除地址外可填「访问凭证」（类型选 Bearer，填令牌）。
2. 保存时服务端把凭证加密落库，接口只回显凭证提示，不回显明文。
3. 员工取数时，服务端解密凭证，与平台自签身份凭证一起发给远端；Apifox 认 Bearer，忽略身份头。
4. 远端返回后，仍按契约只保留可展示字段；标了「允许外发」才进模型上下文。
5. 审计只记服务标识、操作名、结果码、耗时，绝不落凭证。

### 4.3 接口设计

- 修改接口：`POST /api/admin/mcp-services` —— 入参增加可选凭证字段，保存时加密。
- 修改接口：`PATCH /api/admin/mcp-services/[id]` —— 支持更新或清除凭证。
- 新建页面/接口均无；原计划可选的 `POST /api/admin/mcp-services/probe` 本期不实现。

## 5. 前端设计

### 5.1 页面样式与交互

- 登记表单增加「访问凭证」一项：类型下拉（无 / Bearer 令牌）+ 令牌输入框（掩码输入）。✅ 已实现
- 已登记服务详情显示凭证状态（已配置 / 未配置），支持更新或清除，不回显明文。✅ 已实现
- ~~可选：详情里加「从远端拉取工具」按钮~~：本期不纳入。

### 5.2 是否新增页面

- [ ] 新增页面：无。
- [x] 在原页面修改：业务服务页（登记表单与详情，`src/views/business/mcp-services-view.tsx`）。

## 6. 执行清单（勾选用）

> 读法：每一项先说「这一步动了什么」，再说「做完是什么样」。技术细节放上面的设计章节，这里只讲人话。

### 阶段 0 · 凭证存储
- [x] 0.1 服务表加凭证字段
  - 做了什么：给服务表加"加密凭证 + 回显提示"两列。
  - 结果：已写出 `018_business_mcp_credentials.sql`（两列可空，成对与长度约束已加）；**已应用到 `eap_v1_test` 与 `eap_v1_local`**（迁移角色 `eap_v1_migrator`，`ALLOW_DATABASE_MIGRATION=yes`），两库均已核实列、三条约束与迁移记录；`eap_v1_test` 同时补应用了先前缺失的 `017`。
- [x] 0.2 凭证加解密工具
  - 做了什么：加一个把凭证加密、解密的小工具，复用现有加密写法。
  - 结果：已完成 `src/modules/business/credentials.ts`（AES-256-GCM + HKDF，独立派生域，单测覆盖随机 IV / 篡改拒绝 / 密钥校验）。

### 阶段 A · 凭证注入
- [x] A.1 登记与更新支持填凭证
  - 做了什么：登记 / 修改服务时能填凭证，保存后只回显提示。
  - 结果：已完成后端（`service.ts` / `repository.ts` / `contract.ts` / `types.ts`）与前端（`mcp-services-view.tsx`），页面只回显末 4 位提示。
- [x] A.2 只读客户端支持自定义请求头
  - 做了什么：取数时能把凭证随请求头带给远端。
  - 结果：已完成 `src/adapters/mcp/client.ts` 的 `headers` 合并，身份头优先写入以防伪造。
- [x] A.3 取数链路解密注入
  - 做了什么：取数时解密凭证并带上，端到端能取到数。
  - 结果：已完成 `service.ts` 取数时解密并注入，解密失败收敛为错误且不触达远端；单测覆盖。

### 阶段 B · 接入 Apifox
- [ ] B.1 登记 Apifox 服务
  - 做了什么：用真实地址与令牌登记一次 Apifox 服务。
  - 结果：待实测（需真实地址与令牌，待授权后执行）。
- [ ] B.2 落实只读契约
  - 做了什么：把要用的只读工具登记成契约。
  - 结果：待实测（工具清单与字段待实测）。
- [ ] B.3 可选：远端工具探测导入
  - 做了什么：加一个"拉取远端工具"的便捷入口。
  - 结果：**本期不纳入**（用户已确认，避免引入真实出网调用）。

### 阶段 C · 验收与文档
- [ ] C.1 端到端验收
  - 做了什么：验带凭证取数、字段裁剪、未外发只出卡片。
  - 结果：待实测（需真实地址与令牌）。
- [x] C.2 同步文档
  - 做了什么：把接入方式与限制同步进 README 与架构说明。
  - 结果：已同步 README、`overview.md`、`qa-agent-architecture.md`、`iteration-roadmap.md` 与本文件。

---

## 涉及文件（预计）
- 迁移：`src/db/migrations/018_business_mcp_credentials.sql`
- 模块：`src/modules/business/{types,contract,repository,service,http}.ts`、新增 `src/modules/business/credentials.ts`
- 适配：`src/adapters/mcp/client.ts`
- 接口：`src/app/api/admin/mcp-services/**`
- 前端：`src/views/business/mcp-services-view.tsx`
- 配置：`.env.example`

## 关键待授权点
- **应用迁移 018**：应用到测试库 `eap_v1_test` 与开发库 `eap_v1_local`，不碰生产。**状态：已应用（`eap_v1_migrator`，`ALLOW_DATABASE_MIGRATION=yes`），两库均已核实。**
- **凭证加密密钥来源**：✅ 已确认——**独立密钥** `MCP_CREDENTIAL_KEY`（64 位十六进制），不复用 `DOCUMENT_ENCRYPTION_KEY`，避免与文档加密混用。
- **是否纳入"远端工具探测导入"**：✅ 已确认——**本期不纳入**（会引入一次真实出网调用）。
- **出网要求**：生产环境需能访问 `https://api.apifox.com`。

## 约束（不变）
- 只读：写、删、审批类工具不得登记（登记期做只读过滤）。
- 凭证加密存储，审计不落、不回显明文、不进日志。
- 仍按契约裁剪字段；未标「允许外发」的只出结构化卡片。
- 既有资料链路无回归。

## 已确认决策
1. 传输沿用现有 `streamable_http`，不新增传输类型——新版 Apifox MCP 已是 Streamable HTTP。
2. 凭证走"加密列 + 回显提示"，页面永不展示明文。
3. ✅ 凭证加密使用**独立主密钥** `MCP_CREDENTIAL_KEY`（不复用 `DOCUMENT_ENCRYPTION_KEY`）；独立派生域 `eap-business-credential-v1` / `business-service-credential`。密钥留空即拒绝凭证（无凭证服务不受影响）。
4. ✅ **B.3 远端工具探测不纳入本期**，避免引入真实出网调用。
5. ✅ 身份头优先：合并自定义请求头时平台自签 `x-eap-identity` 最后写入，覆盖任何伪造同名头。

## 待测点（不伪造结论）
- **返回体形态**：Apifox 新版 MCP 可能返回"指引写入本地 `.apifox` 的 AgentHits"，不一定直接给出可裁剪的结构化字段；需实测其 `tools/call` 返回是否适配现有字段裁剪链路。
- **协议兼容**：Apifox 声明 `X-Apifox-Api-Version: 2025-09-01`，项目用 `@modelcontextprotocol/client` v2，握手与会话是否兼容待实测。
- **连接模型**：平台当前每次取数新建连接并关闭，需确认 Apifox 是否要求会话复用。
- **鉴权模型差异**：Apifox 是系统级共享文档源（不按员工鉴权），与 mock OA"源侧按员工鉴权"的演示模型不同，需在登记说明里标注。

## 执行约定
本文件仅为计划；由用户指定步骤后再执行，每步先失败测试、最小实现、通过后勾选 `- [ ]`。不提交 Git、不改全局数据库认证。

## 当前状态
- 阶段 0（凭证存储）、阶段 A（凭证注入）、阶段 C.2（同步文档）**已实现并自测通过**（`typecheck` / `lint` / `test` 全通过）。
- 迁移 018 已应用到 `eap_v1_test` 与 `eap_v1_local`（`eap_v1_test` 同时补应用了缺失的 `017`），两库均已核实列、约束与迁移记录。
- 待实测：阶段 B.1/B.2 登记真实 Apifox 服务与落实只读契约、阶段 C.1 端到端验收（需真实地址与令牌）。
- 不纳入：阶段 B.3 远端工具探测导入。
