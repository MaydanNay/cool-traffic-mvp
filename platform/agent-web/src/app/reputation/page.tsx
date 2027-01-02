import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import HubHeader from "@/components/HubHeader";
import ReputationPanel from "@/components/ReputationPanel";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import { getWorkspaceProductAccess, resolveUserWorkspace } from "@/lib/product-access";
import { medeo } from "../catalog/font";
import "../catalog/catalog.css";
import "../ads/ads.css";
import "../sales/sales.css";
import "../hub.css";
import "../crm/digests/team.css";
import "../crm/audit/audit.css";
import "../sales/agent.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return { title: `AI-репутация · ${brand.name}` };
}

export default async function ReputationPage() {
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
    return <SectionDenied text="Нет доступа к разделу «AI-репутация»." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.reputation.enabled) {
    return (
      <SectionDenied
        text="Продукт «AI-репутация (2ГИС / Google)» не подключён."
        href="/?hub=1"
        link="На главную"
      />
    );
  }

  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));

  return (
    <div className={`mcat mads msales maudit ${medeo.variable}`}>
      <div className="shrink-0">
        <HubHeader
          brand={brand}
          userEmail={session.email}
          isAdmin={resolved.role === "admin"}
          isPlatformAdmin={resolved.isPlatformAdmin}
        />
      </div>
      <main className="flex min-h-0 flex-1 overflow-hidden">
        <ReputationPanel workspaceId={resolved.workspaceId} role={resolved.role} />
      </main>
    </div>
  );
}
