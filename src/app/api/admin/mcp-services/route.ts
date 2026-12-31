import { businessService } from "../../../../db/client";
import { requireActor } from "../../../../modules/auth/http";
import { serviceInputFrom } from "../../../../modules/business/http";
import { authorize, failure, json } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 管理员列出已登记的业务服务（含只读契约与状态）。
export async function GET(request: Request) {
  try {
    authorize(request, false);
    const actor = await requireActor(request);
    const business = await businessService();
    const services = await business.listServices(actor);
    const grants = await business.listGrants(actor);
    return json({ actor, services, grants });
  } catch (error) {
    return failure(error);
  }
}

// 登记新服务：保存后默认停用，须显式启用才对外生效。
export async function POST(request: Request) {
  try {
    authorize(request, true);
    const input = await serviceInputFrom(request);
    const actor = await requireActor(request);
    const business = await businessService();
    const service = await business.registerService(actor, input);
    return json({ ok: true, service });
  } catch (error) {
    return failure(error);
  }
}
