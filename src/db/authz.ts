import { LOCAL_OWNER } from "../modules/documents/errors";
import type { ActorContext } from "../modules/auth/types";

export type DocumentAccessScope = Pick<ActorContext, "userKey" | "departmentIds" | "managedDepartmentIds">;

// 仅用于既有底层单测与旧工具默认兼容；HTTP 路由一律传入服务端校验后的真实会话 ActorContext。
export const LEGACY_LOCAL_ACTOR: DocumentAccessScope = {
  userKey: LOCAL_OWNER,
  departmentIds: [],
  managedDepartmentIds: [],
};

/**
 * 统一的文档可读 SQL 条件（单一权威来源，供列表、预览、下载、解析、两路检索、页级读取共用）。
 * 参数占位符：$userIdx = userKey (text), $deptIdx = departmentIds (text[]), $mgrIdx = managedDepartmentIds (text[]).
 *
 * 规则：
 * 1) 本人拥有且存在有效用户读权 ACL；
 * 2) 文档已提交/发布给部门（share_scope = 'department'），该部门在当前用户部门链内，且存在有效部门读权 ACL；
 * 3) 文档已提交/发布给部门，该部门在部门管理员所辖部门（含子部门）内，且存在有效部门读权 ACL。
 * 下属未发布的私有件（share_scope = 'private'）仅满足本人条件，部门管理员与同部门同事一律不可见。
 */
export function documentReadableSql(alias: string, userIdx: number, deptIdx: number, mgrIdx: number): string {
  return `(
    (${alias}.owner_id = $${userIdx} AND EXISTS (
      SELECT 1 FROM eap.document_acl a
      WHERE a.document_id = ${alias}.id
        AND a.subject_type = 'user' AND a.subject_id = $${userIdx}
        AND a.can_read = true AND a.revoked_at IS NULL
    ))
    OR (${alias}.share_scope = 'department'
      AND (${alias}.department_id = ANY($${deptIdx}::text[]) OR ${alias}.department_id = ANY($${mgrIdx}::text[]))
      AND EXISTS (
        SELECT 1 FROM eap.document_acl a
        WHERE a.document_id = ${alias}.id
          AND a.subject_type = 'department' AND a.subject_id = ${alias}.department_id
          AND a.can_read = true AND a.revoked_at IS NULL
      ))
  )`;
}

/**
 * 统一的文档可管理 SQL 条件（触发解析、改分类、发布/撤权、删除）。
 * 规则：本人拥有，或部门管理员对其所辖部门（含子部门）下属已提交/已发布给部门的资料具备管理权。
 */
export function documentManageableSql(alias: string, userIdx: number, mgrIdx: number): string {
  return `(
    (${alias}.owner_id = $${userIdx} AND EXISTS (
      SELECT 1 FROM eap.document_acl a
      WHERE a.document_id = ${alias}.id
        AND a.subject_type = 'user' AND a.subject_id = $${userIdx}
        AND a.can_read = true AND a.revoked_at IS NULL
    ))
    OR (${alias}.share_scope = 'department'
      AND ${alias}.department_id = ANY($${mgrIdx}::text[])
      AND EXISTS (
        SELECT 1 FROM eap.document_acl a
        WHERE a.document_id = ${alias}.id
          AND a.subject_type = 'department' AND a.subject_id = ${alias}.department_id
          AND a.can_read = true AND a.revoked_at IS NULL
      ))
  )`;
}

export function canManageRecord(
  actor: DocumentAccessScope,
  record: { ownerId: string; shareScope?: string; departmentId?: string | null },
): boolean {
  if (record.ownerId === actor.userKey) return true;
  return record.shareScope === "department"
    && Boolean(record.departmentId)
    && actor.managedDepartmentIds.includes(record.departmentId!);
}
