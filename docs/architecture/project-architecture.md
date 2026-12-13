# 企业 Agent 平台 · 页面交互结构

更新日期：2026-11-19。展示当前已有实现，不代表用户已验收所有范围。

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
    View --> Preview["解析与预览弹窗"]
    Preview --> Enqueue["手动入队 / 状态查询"]
    Enqueue --> Job["PostgreSQL 持久化解析任务"]
    Job --> Worker["独立 Node 后台：租约 / 执行令牌"]
    Store --> Worker
    Worker --> PDFJS["可终止 PDF.js 子进程"]
    PDFJS --> Pages["事务发布逐页正文密文"]
    Pages --> Read["授权单页查询与认证解密"]
    Read --> Text["React 纯文本正文"]
    Store --> Original["授权读取原 PDF / 本地 canvas 渲染"]
    Text --> Preview
    Original --> Preview
```

桌面原 PDF / 正文双栏、手机切换，合成三页 PDF 的解析、切页、空页、刷新和服务重启后读取、删除后拒绝访问已验证。删除取消任务并删除派生页面，保留元数据和审计；已传输内容无法撤回。

真实上传进度与取消、中文复杂版面质量、容量性能和备份恢复尚未实测；本轮没有 OCR、检索或问答。运行与安全边界见 [README](../../README.md)，具体状态见[实施计划](../plans/2026-11-07-v1-engineering-compatibility.md)。
