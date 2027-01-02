import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import AdsControlPanel from "@/components/AdsControlPanel";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import {
  AGENT_ADMIN_COOKIE,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import {
  canConfigureConsole,
  getWorkspaceProductAccess,
  resolveUserWorkspace,
} from "@/lib/product-access";

export const dynamic = "force-dynamic";

export default async function AdsControlPage() {
  if (!isAnyAdminAuthConfigured()) {
    return <SectionDenied text={LOGIN_NOT_CONFIGURED} />;
  }

  const cookieStore = await cookies();
  const session = verifyPasswordSessionToken(cookieStore.get(AGENT_ADMIN_COOKIE)?.value);
  if (!session) {
    redirect("/login");
  }

  const resolved = await resolveUserWorkspace(session);
  if (!resolved.ok) {
    return <SectionDenied text="Нет доступа к разделу «Пульт управления рекламой»." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.ads.enabled) {
    return <SectionDenied text="Пульт управления рекламой не подключён." href="/?hub=1" link="На главную" />;
  }

  return (
    <AdsControlPanel
      workspaceId={resolved.workspaceId}
      role={resolved.role}
      analyticsEnabled={access.analytics.enabled}
      canConfigure={canConfigureConsole(resolved)}
    />
  );
}
