import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AdminLeadDetail from "@/components/AdminLeadDetail";
import AppSidebar from "@/components/AppSidebar";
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
import { medeo } from "@/app/catalog/font";
import "@/app/catalog/catalog.css";
import "@/app/ads/ads.css";
import "@/app/crm/digests/team.css";
import "@/app/crm/audit/audit.css";
import "@/app/sales/sales.css";
import "@/app/sales/agent.css";
import "@/app/ads/tool.css";
import "@/app/leads/lead.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return { title: brand.pageTitle };
}

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  if (!isAnyAdminAuthConfigured()) {
    return <SectionDenied text={LOGIN_NOT_CONFIGURED} />;
  }

  const session = verifyPasswordSessionToken((await cookies()).get(AGENT_ADMIN_COOKIE)?.value);
  if (!session) {
    redirect("/login");
  }

  const resolved = await resolveUserWorkspace(session);
  if (!resolved.ok) {
    return <SectionDenied text="Нет доступа к заявке." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.sales.crm) {
    const href = getDefaultSalesHref(access) || "/?hub=1";
    return (
      <SectionDenied
        text="Модуль «CRM и воронка сделок» не подключён."
        href={href}
        link={href === "/?hub=1" ? "На главную" : "Перейти к доступному модулю"}
      />
    );
  }

  const brand = resolveBrandForHost((await headers()).get("host"));
  const { id } = await params;

  return (
    <div className={`mcat mads msales maudit ${medeo.variable}`}>
      <main className="flex min-h-0 flex-1 overflow-hidden max-md:flex-col">
        <AppSidebar
          activeKey="crm"
          role={menuRole(resolved)}
          salesAccess={access.sales}
          showHubLink={resolved.isPlatformAdmin || getActiveProductEntries(access, resolved.role).length > 1}
          isPlatformAdmin={resolved.isPlatformAdmin}
          brandName={brand.name}
        />
        <AdminLeadDetail
          leadId={id}
          workspaceId={resolved.workspaceId}
          canEdit={resolved.role !== "viewer"}
          chatsEnabled={access.sales.aiSeller}
        />
      </main>
    </div>
  );
}
