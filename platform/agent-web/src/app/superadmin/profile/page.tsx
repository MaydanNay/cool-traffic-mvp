import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import ClientProfileAdminPanel from "@/components/ClientProfileAdminPanel";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import SuperadminHeader from "@/components/SuperadminHeader";
import { getAdminClientProfile } from "@/lib/client-profile";
import { buildClientProfileExports } from "@/lib/client-profile-export";
import { resolveClientIntegrations } from "@/lib/client-profile-integrations";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import {
  isPlatformAdminAuthConfigured,
  isPlatformAdminSession,
} from "@/lib/platform-admin-auth";
import {
  DEFAULT_WORKSPACE_ID,
  listKnownWorkspaces,
  normalizeWorkspaceId,
} from "@/lib/workspace-modules";
import { medeo } from "@/app/catalog/font";
import "@/app/catalog/catalog.css";
import "@/app/ads/ads.css";
import "@/app/crm/digests/team.css";
import "@/app/crm/audit/audit.css";
import "@/app/sales/sales.css";
import "@/app/sales/agent.css";
import "@/app/ads/tool.css";
import "@/app/sales/tools.css";
import "@/app/superadmin/superadmin.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Профиль клиента" };

async function loadInitial(requestedWorkspaceId?: string) {
  try {
    const workspaces = await listKnownWorkspaces();
    let workspaceId = workspaces[0]?.workspaceId || DEFAULT_WORKSPACE_ID;
    if (requestedWorkspaceId) {
      try {
        workspaceId = normalizeWorkspaceId(requestedWorkspaceId);
      } catch {
        // Невалидный query-параметр игнорируем и открываем первый известный воркспейс
      }
    }
    const dto = await getAdminClientProfile(workspaceId);
    const [exportsData, integrations] = await Promise.all([
      Promise.resolve(buildClientProfileExports(dto.workspaceId, dto.profile, dto.updatedAt)),
      resolveClientIntegrations(dto.workspaceId, dto.profile),
    ]);
    return {
      workspaces,
      initial: dto,
      exportsData,
      integrations,
    };
  } catch (error) {
    console.error("[superadmin/profile] ошибка загрузки из БД", error);
    return null;
  }
}

export default async function SuperadminClientProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string }>;
}) {
  if (!isAnyAdminAuthConfigured()) {
    return <SectionDenied text={LOGIN_NOT_CONFIGURED} />;
  }

  const session = verifyPasswordSessionToken(
    (await cookies()).get(AGENT_ADMIN_COOKIE)?.value
  );
  if (!session) {
    redirect("/login");
  }

  if (!isPlatformAdminAuthConfigured() || !isPlatformAdminSession(session)) {
    return (
      <SectionDenied
        text="Профиль клиента открыт только администратору платформы."
        href="/?hub=1"
        link="На главную"
      />
    );
  }

  const params = await searchParams;
  const loaded = await loadInitial(params.workspaceId);
  if (!loaded) {
    return (
      <SectionDenied
        text="База данных не отвечает, профиль клиента не загружен."
        href="/superadmin/profile"
        link="Попробовать ещё раз"
      />
    );
  }

  return (
    <div className={`mcat mads mstool ${medeo.variable}`}>
      <SuperadminHeader active="/superadmin/profile" />
      <main className="mcat-wrap mads-main">
        <div className="mads-title">
          <div>
            <h1>Профиль клиента</h1>
            <p>
              Единая карточка клиента для всех сервисов и анкета для заполнения
              бизнесом. Вы вошли как {session.email}
            </p>
          </div>
        </div>
        <ClientProfileAdminPanel
          initialWorkspaces={loaded.workspaces}
          initialDto={loaded.initial}
          initialExports={loaded.exportsData}
          initialIntegrations={loaded.integrations}
        />
      </main>
    </div>
  );
}
