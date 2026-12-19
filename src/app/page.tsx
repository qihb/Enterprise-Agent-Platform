import { readConfig } from "../db/config";
import { requireActor } from "../modules/auth/guard";
import { DocumentWorkspace } from "../views/documents/workspace";

export const dynamic = "force-dynamic";

export default async function Home() {
  await requireActor();
  let initialUnavailable = false;
  try { readConfig(); } catch { initialUnavailable = true; }
  return <DocumentWorkspace initialUnavailable={initialUnavailable} />;
}
