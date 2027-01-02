import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import HubHeader from "@/components/HubHeader";
import IntegrationsCenterPanel from "@/components/IntegrationsCenterPanel";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import { resolveUserWorkspace } from "@/lib/product-access";
import { medeo } from "@/app/catalog/font";
import "@/app/catalog/catalog.css";
import "@/app/ads/ads.css";
import "@/app/crm/digests/team.css";
import "@/app/crm/audit/audit.css";
import "@/app/hub.css";
import "./integrations.css";

export const dynamic = "force-dynamic";

const shell = `mcat mads maudit ${medeo.variable}`;

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  return buildOgMetadata({
    headers: h,
    title: `Интеграции — ${resolveBrandForHost(h.get("host")).name}`,
    pathname: "/integrations",
  });
}

export default async function IntegrationsCenterPage() {
  if (!isAnyAdminAuthConfigured()) {
    return (
      <div className={shell}>
        <div className="mhub-center">
          <div className="mhub-message">
            <h1>Вход не настроен</h1>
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

  const resolved = await resolveUserWorkspace(session);
  if (!resolved.ok || (resolved.role !== "admin" && !resolved.isPlatformAdmin)) {
    return (
      <div className={shell}>
        <div className="mhub-center">
          <div className="mhub-message">
            <h1>Нет доступа</h1>
            <p>Интеграции настраивает только администратор.</p>
            <Link href="/?hub=1" className="mcat-btn mcat-btn--quiet">
              На главную
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const h = await headers();

  return (
    <div className={shell}>
      <HubHeader
        brand={resolveBrandForHost(h.get("host"))}
        userEmail={session.email}
        isAdmin={resolved.role === "admin"}
        isPlatformAdmin={resolved.isPlatformAdmin}
        active="/integrations"
      />
      <IntegrationsCenterPanel workspaceId={resolved.workspaceId} />
    </div>
  );
}
