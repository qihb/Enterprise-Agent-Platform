import { requireActor } from "../../../modules/auth/guard";
import { PermissionsView } from "../../../views/auth/permissions-view";

export const dynamic = "force-dynamic";

export default async function AdminPermissionsPage() {
  await requireActor();
  return <PermissionsView />;
}
