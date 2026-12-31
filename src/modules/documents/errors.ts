export const errors = {
  not_configured: [503, "本地保存尚未配置，请先配置专用数据库和文件加密密钥。"],
  unauthorized: [401, "登录状态已失效，请重新登录。"],
  forbidden: [403, "仅允许本机同源访问。"],
  upload_forbidden: [403, "暂未开通资料上传权限，请联系平台或部门管理员配置。"],
  permission_denied: [403, "无权执行此操作。"],
  external_blocked: [403, "命中未批准外发或受限资料，已阻止发送到外部模型。"],
  invalid_request: [400, "请求参数无效。"],
  invalid_pdf: [400, "请选择有效的 PDF、DOCX、Markdown、纯文本或 Excel 文件。"],
  too_large: [413, "单个文件不能超过 100 MB。"],
  not_found: [404, "资料不存在或已不可访问。"],
  invalid_type: [400, "资料类型不在受控范围内。"],
  restricted_document: [400, "严格受限的资料不允许外发。"],
  storage_failed: [503, "文件保存或读取失败，请稍后重试。"],
  database_failed: [503, "数据库暂不可用，资料操作未完成。"],
  save_uncertain: [503, "保存结果尚未确认，请刷新资料列表后再重试。"],
  embedding_failed: [503, "语义指纹生成失败，请稍后重试。"],
  invalid_query: [400, "请输入 1–200 字的有效问题。"],
  llm_failed: [503, "答案生成失败，请稍后重试。"],
} as const;

export class DocumentError extends Error {
  readonly code: keyof typeof errors;
  constructor(code: keyof typeof errors) {
    super(errors[code][1]);
    this.name = "DocumentError";
    this.code = code;
  }
}

export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const LOCAL_OWNER = "local-demo";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
