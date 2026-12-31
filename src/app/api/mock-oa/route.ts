import { createMcpHandler, fromJsonSchema, McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { mockUserKey } from "../../../modules/auth/mock-provider";
import { IDENTITY_HEADER, verifyIdentityCredential } from "../../../modules/business/identity";
import { mcpConfig } from "../../../db/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 模拟 OA 报销单服务（合成数据，只读）：应用内只读 MCP over Streamable HTTP 端点，
// 供阶段 3 打通「登记式只读业务接入」整条链路。全部为合成数据，不接真实报销数据、不使用真实员工信息。
// 可见性由平台签发的员工身份凭证（x-eap-identity）决定，源端自行判断「本人 / 代审 / 无权」，
// 平台不代其过滤——这正是「权限在源侧执行」的演示。

type Claim = {
  claimNo: string;
  applicant: { userKey: string; name: string };
  approver: { userKey: string; name: string };
  amount: number;
  currency: string;
  status: string;
  submittedAt: string;
};

const CLAIMS: readonly Claim[] = [
  {
    claimNo: "BX-2001", applicant: { userKey: mockUserKey("emp-a"), name: "研发部员工 A" },
    approver: { userKey: mockUserKey("mgr-rd"), name: "研发部管理员 M" },
    amount: 1280.5, currency: "CNY", status: "审批中", submittedAt: "2026-12-20T09:30:00+08:00",
  },
  {
    claimNo: "BX-2002", applicant: { userKey: mockUserKey("emp-b"), name: "前端组员工 B" },
    approver: { userKey: mockUserKey("mgr-rd"), name: "研发部管理员 M" },
    amount: 366, currency: "CNY", status: "已通过", submittedAt: "2026-12-18T14:05:00+08:00",
  },
  {
    claimNo: "BX-2003", applicant: { userKey: mockUserKey("emp-c"), name: "财务部员工 C" },
    approver: { userKey: mockUserKey("admin"), name: "平台管理员" },
    amount: 2048, currency: "CNY", status: "已驳回", submittedAt: "2026-12-15T10:00:00+08:00",
  },
];

// 只回可展示字段：远端以「本人 / 代审」标注当前身份与记录的可见关系。
function fieldsOf(claim: Claim, view: "本人" | "代审") {
  return {
    claimNo: claim.claimNo,
    view,
    applicant: claim.applicant.name,
    approver: claim.approver.name,
    amount: claim.amount,
    currency: claim.currency,
    status: claim.status,
    submittedAt: claim.submittedAt,
  };
}

function asResult(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

const CLAIM_INPUT = fromJsonSchema<{ claimNo?: string }>({
  type: "object",
  properties: { claimNo: { type: "string", minLength: 1, maxLength: 64 } },
  additionalProperties: false,
});

// 一次只读取数：凭证无效 → 无权；记录不存在 → 未找到；本人或代审 → 返回可展示字段。
function lookup(claimNo: string | undefined, actorKey: string | null) {
  if (!actorKey) return asResult({ status: "denied" });
  const target = typeof claimNo === "string" ? CLAIMS.find((claim) => claim.claimNo === claimNo.trim()) : undefined;
  if (!target) return asResult({ status: "not_found" });
  if (target.applicant.userKey === actorKey) return asResult({ status: "ok", fields: fieldsOf(target, "本人") });
  if (target.approver.userKey === actorKey) return asResult({ status: "ok", fields: fieldsOf(target, "代审") });
  return asResult({ status: "denied" });
}

// 从原始 HTTP 请求头取平台签发的员工身份凭证并验签；缺密钥或凭证非法一律视为无权。
function actorKeyFrom(ctx: ServerContext): string | null {
  const secret = mcpConfig().identitySigningKey;
  if (!secret) return null;
  const token = ctx.http?.req?.headers.get(IDENTITY_HEADER) ?? "";
  return verifyIdentityCredential(token, secret)?.sub ?? null;
}

function buildServer(): McpServer {
  const server = new McpServer({ name: "mock-oa-expense", version: "1.0.0" });
  server.registerTool(
    "expense_claim_get",
    {
      title: "查询报销单",
      description: "按报销单号查询报销单详情（只读）。可见性由员工身份决定：本人或代审可见，其余返回无权。",
      inputSchema: CLAIM_INPUT,
    },
    ({ claimNo }, ctx) => lookup(claimNo, actorKeyFrom(ctx)),
  );
  return server;
}

const handler = createMcpHandler(() => buildServer());

// MCP over Streamable HTTP：POST 承载请求交互，GET / DELETE 交回 SDK 统一处置（会话操作）。
export async function POST(request: Request) {
  return handler.fetch(request);
}

export async function GET(request: Request) {
  return handler.fetch(request);
}

export async function DELETE(request: Request) {
  return handler.fetch(request);
}
