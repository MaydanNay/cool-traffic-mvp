import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AppSidebar from "@/components/AppSidebar";
import CrmBoardPanel from "@/components/CrmBoardPanel";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import {
  getActiveProductEntries,
  getDefaultSalesHref,
  getWorkspaceProductAccess,
  menuRole,
  resolveUserWorkspace,
} from "@/lib/product-access";
import { medeo } from "../catalog/font";
import "../catalog/catalog.css";
import "../ads/ads.css";
import "../sales/sales.css";
import "./crm.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return { title: brand.pageTitle };
}

export default async function CrmPage() {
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
    return <SectionDenied text="Нет доступа к разделу «CRM»." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  const activeProducts = getActiveProductEntries(access, resolved.role);
  const showHubLink = resolved.isPlatformAdmin || activeProducts.length > 1;

  if (!access.sales.crm) {
    const fallbackHref = getDefaultSalesHref(access) || "/?hub=1";
    const fallbackLabel =
      fallbackHref === "/?hub=1" ? "На главную" : "Перейти к доступному модулю";
    return <SectionDenied text="Модуль «CRM и воронка сделок» не подключён." href={fallbackHref} link={fallbackLabel} />;
  }

  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));

  return (
    <div className={`mcat mads msales mcrm ${medeo.variable}`}>
      <main className="flex min-h-0 flex-1 overflow-hidden max-md:flex-col">
        <AppSidebar
          activeKey="crm"
          role={menuRole(resolved)}
          salesAccess={access.sales}
          showHubLink={showHubLink}
          isPlatformAdmin={resolved.isPlatformAdmin}
          brandName={brand.name}
        />
        <CrmBoardPanel
          workspaceId={resolved.workspaceId}
          role={resolved.role}
          actorId={resolved.actorId}
          consultantEnabled={access.sales.aiSeller}
          auditEnabled={access.sales.salesAudit}
          voiceEnabled={access.sales.voiceSales}
        />
      </main>
    </div>
  );
}
