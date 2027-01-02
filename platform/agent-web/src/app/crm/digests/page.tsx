import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import StandupDigestsPanel from "@/components/StandupDigestsPanel";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import {
  AGENT_ADMIN_COOKIE,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import {
  getActiveProductEntries,
  getWorkspaceProductAccess,
  resolveUserWorkspace,
} from "@/lib/product-access";
import { medeo } from "../../catalog/font";
import "../../catalog/catalog.css";
import "../../ads/ads.css";
import "./team.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return { title: `${brand.name} — Управление командой` };
}

export default async function CrmDigestsPage() {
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
    return <SectionDenied text="Нет доступа к разделу «Управление командой»." href="/?hub=1" link="На главную" />;
  }

  if (resolved.role === "viewer") {
    return <SectionDenied text="Наблюдателю раздел «Управление командой» закрыт." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.team.enabled) {
    return <SectionDenied text="Раздел «Управление командой» не подключён." href="/?hub=1" link="На главную" />;
  }

  const activeProducts = getActiveProductEntries(access, resolved.role);
  const showHubLink = resolved.isPlatformAdmin || activeProducts.length > 1;

  return (
    <div className={`mcat mads mteam ${medeo.variable}`}>
      <StandupDigestsPanel
        workspaceId={resolved.workspaceId}
        role={resolved.role}
        initialCalendarEnabled={access.team.googleCalendar}
        showHubLink={showHubLink}
      />
    </div>
  );
}
