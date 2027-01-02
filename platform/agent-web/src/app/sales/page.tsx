import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AdminConsultantPanel from "@/components/AdminConsultantPanel";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import {
  AGENT_ADMIN_COOKIE,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import {
  canConfigureConsole,
  getActiveProductEntries,
  getDefaultSalesHref,
  getWorkspaceProductAccess,
  menuRole,
  resolveUserWorkspace,
} from "@/lib/product-access";
import { medeo } from "../catalog/font";
import "../catalog/catalog.css";
import "../ads/ads.css";
import "@/app/crm/digests/team.css";
import "@/app/crm/audit/audit.css";
import "./sales.css";
import "./agent.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return { title: brand.pageTitle };
}

export default async function SalesConsolePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; conversationId?: string }>;
}) {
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
    return <SectionDenied text="Нет доступа к разделу «Отдел продаж»." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  const activeProducts = getActiveProductEntries(access, resolved.role);
  const showHubLink = resolved.isPlatformAdmin || activeProducts.length > 1;
  const sp = await searchParams;
  const requestedTab = sp.tab;

  if (!canConfigureConsole(resolved) && (requestedTab === "settings" || requestedTab === "knowledge")) {
    if (access.sales.aiSeller) {
      redirect("/sales?tab=chats");
    }
    redirect(getDefaultSalesHref(access) || "/?hub=1");
  }

  if (!access.sales.enabled && resolved.role !== "admin") {
    return <SectionDenied text="Отдел продаж не подключён." href="/?hub=1" link="На главную" />;
  }

  if (!access.sales.aiSeller && requestedTab !== "settings") {
    const fallbackHref = getDefaultSalesHref(access);
    if (fallbackHref && !fallbackHref.startsWith("/sales")) {
      redirect(fallbackHref);
    }
    return <SectionDenied text="Модуль «AI-продавец и диалоги» не подключён." href="/?hub=1" link="На главную" />;
  }

  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));

  return (
    <div className={`mcat mads msales ${medeo.variable}`}>
      <main className="flex min-h-0 flex-1 overflow-hidden">
        <AdminConsultantPanel
          role={menuRole(resolved)}
          isWorkspaceAdmin={resolved.role === "admin"}
          salesAccess={access.sales}
          showHubLink={showHubLink}
          isPlatformAdmin={resolved.isPlatformAdmin}
          brandName={brand.name}
        />
      </main>
    </div>
  );
}
