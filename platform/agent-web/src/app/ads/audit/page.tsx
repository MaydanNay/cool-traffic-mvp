import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import MetaAdsAuditPanel from "@/components/MetaAdsAuditPanel";
import AdsDenied from "@/components/ads/AdsDenied";
import AdsHeader from "@/components/ads/AdsHeader";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import { getWorkspaceProductAccess, resolveUserWorkspace } from "@/lib/product-access";
import "@/app/crm/digests/team.css";
import "@/app/crm/audit/audit.css";
import "@/app/sales/agent.css";
import "../tool.css";

export const dynamic = "force-dynamic";

export default async function MetaAdsAuditPage() {
  if (!isAnyAdminAuthConfigured()) {
    return <AdsDenied text="Вход не настроен: на сервере не заданы данные администратора." />;
  }

  const cookieStore = await cookies();
  const session = verifyPasswordSessionToken(cookieStore.get(AGENT_ADMIN_COOKIE)?.value);
  if (!session) {
    redirect("/login");
  }

  const resolved = await resolveUserWorkspace(session);
  if (!resolved.ok) {
    return <AdsDenied text="Нет доступа к разделу «AI-аудит рекламы»." href="/?hub=1" link="На главную" />;
  }

  if (resolved.role === "viewer") {
    return (
      <AdsDenied
        text="AI-аудит рекламы открыт администратору и менеджеру."
        href="/ads"
        link="В пульт рекламы"
      />
    );
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.ads.enabled && !access.sales.enabled && resolved.role !== "admin") {
    return <AdsDenied text="Реклама и отдел продаж не подключены." href="/?hub=1" link="На главную" />;
  }

  const h = await headers();
  const brand = resolveBrandForHost(h.get("x-forwarded-host") || h.get("host"));

  return (
    <>
      <AdsHeader active="/ads/audit" analyticsEnabled={access.analytics.enabled} />
      <main className="mcat-wrap mads-main">
        <div className="mads-title">
          <div>
            <h1>AI-аудит рекламы</h1>
            <p>Покажет, где кабинет теряет деньги, и соберёт отчёт для клиента</p>
          </div>
          {brand.key !== "client" && (
            <div className="mads-title__side">
              <Link href="/sales/kp" className="mads-link">
                Конструктор КП
              </Link>
              <Link href="/sales/scripts" className="mads-link">
                Скрипты дожима
              </Link>
            </div>
          )}
        </div>
        <MetaAdsAuditPanel workspaceId={resolved.workspaceId} />
      </main>
    </>
  );
}
