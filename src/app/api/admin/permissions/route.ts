import { authService } from "../../../../db/client";
import { requireActor } from "../../../../modules/auth/http";
import { authorize, failure, json } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    authorize(request, false);
    const actor = await requireActor(request);
    const auth = await authService();
    const data = await auth.listManagedPermissions(actor);
    return json({ actor, ...data });
  } catch (error) {
    return failure(error);
  }
}
