import { requireActor } from "../../modules/auth/guard";
import { SettingsView } from "../../views/settings/settings-view";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  await requireActor();
  return <SettingsView />;
}
