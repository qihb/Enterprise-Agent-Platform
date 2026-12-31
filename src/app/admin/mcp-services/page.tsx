import { requireActor } from "../../../modules/auth/guard";
import { McpServicesView } from "../../../views/business/mcp-services-view";

export const dynamic = "force-dynamic";

export default async function AdminMcpServicesPage() {
  await requireActor();
  return <McpServicesView />;
}
