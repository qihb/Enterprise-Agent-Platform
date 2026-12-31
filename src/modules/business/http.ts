import { parseJsonBody } from "../auth/http";
import { DocumentError } from "../documents/errors";
import type { BusinessServiceInput, BusinessServiceUpdateInput, GrantSubjectType } from "./types";

// 管理端入参解析：此处只做「形状」层面的最小校验，字段取值一律交给 contract.ts 归一化，
// 保证落库内容与迁移 CHECK 自洽，避免两处规则分散。

export function serviceInputFrom(request: Request): Promise<BusinessServiceInput> {
  return parseJsonBody<BusinessServiceInput>(request);
}

export function serviceUpdateFrom(request: Request): Promise<BusinessServiceUpdateInput> {
  return parseJsonBody<BusinessServiceUpdateInput>(request);
}

export type GrantRequest = { subjectType: GrantSubjectType; subjectId: string; canUse: boolean };

// 授权入参：主体类型走查询参数（缺省按「员工」处理），主体标识在路径段，授权开关在请求体。
export async function grantRequest(
  request: Request,
  rawSubjectId: string,
): Promise<GrantRequest> {
  const subjectType = new URL(request.url).searchParams.get("subjectType") ?? "user";
  if (subjectType !== "user" && subjectType !== "department") throw new DocumentError("invalid_request");
  let subjectId: string;
  try {
    subjectId = decodeURIComponent(rawSubjectId).trim();
  } catch {
    throw new DocumentError("invalid_request");
  }
  if (!subjectId) throw new DocumentError("invalid_request");
  const body = await parseJsonBody<{ canUse?: unknown }>(request);
  if (typeof body.canUse !== "boolean") throw new DocumentError("invalid_request");
  return { subjectType, subjectId, canUse: body.canUse };
}
