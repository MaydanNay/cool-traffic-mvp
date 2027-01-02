import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import AppSidebar from "@/components/AppSidebar";
import DuplicatesPanel from "@/components/DuplicatesPanel";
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
import { medeo } from "../../catalog/font";
import "../../catalog/catalog.css";
import "../../ads/ads.css";
import "../../sales/sales.css";
import "../digests/team.css";
import "../audit/audit.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return { title: brand.pageTitle };
}

export default async function DuplicatesPage() {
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
    return <SectionDenied text="Нет доступа к разделу «Дубли контактов»." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  const activeProducts = getActiveProductEntries(access, resolved.role);
  const showHubLink = resolved.isPlatformAdmin || activeProducts.length > 1;

  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));

  if (!access.sales.crm || resolved.role !== "admin") {
    const fallbackHref = getDefaultSalesHref(access) || "/?hub=1";
    const fallbackLabel = fallbackHref === "/?hub=1" ? "На главную" : "Вернуться в Отдел продаж";
    return (
      <div className={`mcat mads msales maudit ${medeo.variable}`}>
        <main className="flex min-h-0 flex-1 overflow-hidden max-md:flex-col">
          {access.sales.enabled && (
            <AppSidebar
              activeKey="duplicates"
              role={menuRole(resolved)}
              salesAccess={access.sales}
              showHubLink={showHubLink}
              isPlatformAdmin={resolved.isPlatformAdmin}
              brandName={brand.name}
            />
          )}
          <div className="maudit-off">
            <p>Раздел доступен администратору при включённой CRM</p>
            <Link href={fallbackHref} className="mcat-btn mcat-btn--quiet">
              {fallbackLabel}
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className={`mcat mads msales maudit ${medeo.variable}`}>
      <main className="flex min-h-0 flex-1 overflow-hidden max-md:flex-col">
        <AppSidebar
          activeKey="duplicates"
          role={menuRole(resolved)}
          salesAccess={access.sales}
          showHubLink={showHubLink}
          isPlatformAdmin={resolved.isPlatformAdmin}
          brandName={brand.name}
        />
        <div className="min-w-0 flex-1 overflow-y-auto p-4">
          <DuplicatesPanel workspaceId={resolved.workspaceId} />
        </div>
      </main>
    </div>
  );
}
