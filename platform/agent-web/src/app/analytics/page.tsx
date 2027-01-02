import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import CapiAnalyticsPanel from "@/components/CapiAnalyticsPanel";
import AdsHeader from "@/components/ads/AdsHeader";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import {
  getWorkspaceProductAccess,
  resolveUserWorkspace,
} from "@/lib/product-access";
import { medeo } from "../catalog/font";
import "../catalog/catalog.css";
import "../ads/ads.css";
import "../sales/sales.css";
import "../crm/digests/team.css";
import "../crm/audit/audit.css";
import "./analytics.css";

export const dynamic = "force-dynamic";

const shell = `mcat mads msales maudit mana ${medeo.variable}`;

export default async function AnalyticsPage() {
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
    return <SectionDenied text="Нет доступа к разделу «Аналитика и CAPI»." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.analytics.enabled) {
    return (
      <div className={shell}>
        <div className="maudit-off">
          <p>«Аналитика и CAPI» не подключена</p>
          <Link href="/?hub=1" className="mcat-btn mcat-btn--quiet">
            На главную
          </Link>
        </div>
      </div>
    );
  }

  // «Аналитика и CAPI» относится к разделу «Управление рекламой», а не к CRM.
  if (access.ads.enabled) {
    return (
      <div className={shell}>
        <div className="shrink-0 pb-2.5 min-[1000px]:pb-0">
          <AdsHeader active="/analytics" canEdit={resolved.role !== "viewer"} analyticsEnabled />
        </div>
        <CapiAnalyticsPanel workspaceId={resolved.workspaceId} role={resolved.role} hideLogout />
      </div>
    );
  }

  return (
    <div className={shell}>
      <CapiAnalyticsPanel workspaceId={resolved.workspaceId} role={resolved.role} />
    </div>
  );
}
