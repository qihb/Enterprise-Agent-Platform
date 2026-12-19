import { redirect } from "next/navigation";
import { resolveSession } from "../../modules/auth/guard";
import { LoginView } from "../../views/auth/login-view";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const resolution = await resolveSession();
  if (resolution.state === "authenticated") redirect("/");
  return <LoginView />;
}
