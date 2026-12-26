# 企业 Agent 平台 · 页面交互结构

更新日期：2026-12-26。下图跟随当前实现，替代早期同名 PNG/SVG 页面图。

```mermaid
flowchart TD
    Page["Next.js 首页"] --> View["React 资料库组件"]
    CSS["原生 CSS：桌面 / 手机布局"] --> View
    View --> Input["选择文件 / 拖拽 PDF"]
    Input --> Check["文件类型 / 100 MB 大小校验"]
    Check --> Feedback["未配置或非法文件提示"]
    Check --> Upload["XMLHttpRequest 上传交互代码"]
    Upload --> State["进度 / 取消 / 超时 / 失败提示"]
    View --> Refresh["fetch 重新检查列表"]
    Upload --> API["文档接口：所属人 / ACL / 状态校验"]
    API --> Store["仓库外 AES-256-GCM 原文件"]
    API --> Meta["PostgreSQL 文档 / ACL / 审计"]
    View --> List["资料列表：名称筛选 / 类型编辑 / 解析状态"]
    View --> Preview["解析与预览弹窗"]
    List --> Enqueue["手动入队 / 轮询状态与进度"]
    Preview --> Enqueue
    List --> Classify["受控资料类型更新"]
    Classify --> Meta
    Enqueue --> Job["PostgreSQL 持久化解析任务"]
    Job --> Worker["独立 Node 后台：租约 / 执行令牌"]
    Store --> Worker
    Worker --> PDFJS["可终止 PDF.js 子进程"]
    PDFJS --> Pages["事务发布逐页正文密文"]
    Pages --> Read["授权单页查询与认证解密"]
    Pages --> Index["发布后分类 / 建分块索引"]
    Read --> Text["React 纯文本正文"]
    Store --> Original["授权读取原 PDF / 本地 canvas 渲染"]
    Text --> Preview
    Original --> Preview
    View --> Cross["跨资料库提问 + 历史会话"]
    Preview --> Single["当前资料提问"]
    Cross --> Agent["统一问答编排：改写追问 → 清单 + 相关片段"]
    Single --> Agent
    Index --> Agent
    Meta --> Agent
    Agent --> Stream["SSE 流式逐字回答 + 可停止"]
    Stream --> Answer["清单或答案 + 可点页码引用"]
    Answer --> Preview
    Cross --> Sessions["会话列表 / 新建 / 切换 / 删除"]
    Sessions --> Meta
    Sessions --> ChatCipher["会话标题 / 消息 / 摘要 AES-256-GCM"]
    ChatCipher --> Meta
```

桌面原 PDF / 正文双栏、手机切换。列表和预览显示排队、进度或失败原因；超过 200 页时可显示探测到的实际页数。PDF.js 的 worker、字体、CMap 和 WASM 通过本地资源路由加载，不依赖 CDN。

跨资料库提问在全站右下角悬浮窗口里进行，升级为**多会话**：会话标题、消息与滚动摘要统一加密持久化在服务端（`eap.chat_sessions` / `eap.chat_messages` / `eap.chat_summaries`），刷新、关窗重开、切页都会恢复；窗口内可展开历史会话列表、切换续聊、新建空白会话或删除单条会话（「新对话」不再清空旧记录）。两处问答均接入 SSE 流式逐字输出与「停止生成」，等待阶段显示「理解问题中 / 查阅资料中 / 生成回答中」。单份资料提问的历史仍在组件内存中维护，页面重载不恢复。单份答案点引用跳到当前资料对应页；跨库答案点引用跳到资料库页并用 `/?doc=<id>&page=<n>` 定位到对应资料页。没有 OCR，扫描件仍可看原 PDF，但不代表有正文索引。

运行见 [README](../../README.md)，模块、数据表和安全边界见[系统架构](overview.md)，交付和验证范围见[功能交付路线](../plans/iteration-roadmap.md)。
