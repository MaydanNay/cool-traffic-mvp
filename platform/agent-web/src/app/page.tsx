import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AdminLogoutButton from "@/components/AdminLogoutButton";
import ProductHubPanel from "@/components/ProductHubPanel";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import {
  getDefaultSalesHref,
  getSingleProductHref,
  getWorkspaceProductAccess,
  resolveUserWorkspace,
} from "@/lib/product-access";
import { medeo } from "@/app/catalog/font";
import "@/app/catalog/catalog.css";
import "@/app/ads/ads.css";
import "@/app/hub.css";

export const dynamic = "force-dynamic";

const shell = `mcat mads ${medeo.variable}`;

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return buildOgMetadata({
    headers: h,
    title: brand.pageTitle,
    pathname: "/",
  });
}

export default async function ProductHubPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; conversationId?: string; hub?: string }>;
}) {
  if (!isAnyAdminAuthConfigured()) {
    return (
      <div className={shell}>
        <div className="mhub-center">
          <div className="mhub-message">
            <h1>Вход не настроен</h1>
            <p>
              Задайте AGENT_ADMIN_EMAIL и AGENT_ADMIN_PASSWORD (или CRM_ADMIN_*) либо ADMIN_BOT_TOKEN и
              CRM_ADMIN_TELEGRAM_IDS / USERNAMES.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const cookieStore = await cookies();
  const session = verifyPasswordSessionToken(cookieStore.get(AGENT_ADMIN_COOKIE)?.value);
  if (!session) {
    redirect("/login");
  }

  const sp = await searchParams;

  // Обратная совместимость старых ссылок из уведомлений и закладок
  if (sp.tab === "crm") {
    redirect("/crm");
  }
  if (sp.tab === "chats" || sp.tab === "knowledge" || sp.tab === "settings" || sp.conversationId) {
    const params = new URLSearchParams();
    if (sp.tab === "chats" || sp.tab === "knowledge" || sp.tab === "settings") {
      params.set("tab", sp.tab);
    } else {
      params.set("tab", "chats");
    }
    if (sp.conversationId) {
      params.set("conversationId", sp.conversationId);
    }
    redirect(`/sales?${params.toString()}`);
  }

  const resolved = await resolveUserWorkspace(session);
  if (!resolved.ok) {
    return (
      <div className={shell}>
        <div className="mhub-center">
          <div className="mhub-message">
            <h1>Нет доступа</h1>
            <p>
              У {session.email} нет доступа к платформе. Попросите администратора добавить вас или войдите под
              другим email.
            </p>
            <AdminLogoutButton label="Выйти из аккаунта" />
          </div>
        </div>
      </div>
    );
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));

  // У клиента с одним продуктом (или только рекламой) выбирать не из чего
  if (brand.key === "client" && brand.defaultHome) {
    if (access.ads.enabled) redirect("/ads/campaigns");
    if (access.analytics.enabled) redirect("/analytics");
    if (access.reputation.enabled) redirect("/reputation");
    if (access.team.enabled && resolved.role !== "viewer") redirect("/crm/digests");
    if (access.sales.enabled) {
      const salesHref = getDefaultSalesHref(access);
      if (salesHref) redirect(salesHref);
    }
  }

  // На домене AI Pro School (agent.ai-pro-school.kz) корень сразу открывает Отдел продаж
  // даже для platform admin, если явно не запрошен ?hub=1.
  if (sp.hub !== "1" && brand.key === "aipro") {
    const salesHref = getDefaultSalesHref(access);
    if (salesHref) {
      redirect(salesHref);
    }
  }

  // На домене AI-репутации (reviews.maydi.net) корень сразу открывает кабинет отзывов.
  if (sp.hub !== "1" && brand.defaultHome === "/reputation" && access.reputation.enabled) {
    redirect("/reputation");
  }

  // Если у обычного пользователя куплен ровно 1 продукт — сразу открываем его
  if (sp.hub !== "1" && !resolved.isPlatformAdmin) {
    const singleHref = getSingleProductHref(access, resolved.role);
    if (singleHref) {
      redirect(singleHref);
    }
  }

  return (
    <div className={shell}>
      <ProductHubPanel
        userEmail={session.email}
        role={resolved.role}
        isPlatformAdmin={resolved.isPlatformAdmin}
        access={access}
        defaultSalesHref={getDefaultSalesHref(access)}
        brand={brand}
      />
    </div>
  );
}
