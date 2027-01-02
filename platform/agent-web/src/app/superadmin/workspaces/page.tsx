import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import SuperadminHeader from "@/components/SuperadminHeader";
import SuperadminWorkspacesPanel from "@/components/SuperadminWorkspacesPanel";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import { isPlatformAdminAuthConfigured, isPlatformAdminSession } from "@/lib/platform-admin-auth";
import {
  DEFAULT_WORKSPACE_ID,
  listKnownWorkspaces,
  listWorkspaceModulesWithEffectiveState,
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
export const metadata: Metadata = { title: "Рабочие пространства" };

async function loadInitial() {
  try {
    const workspaces = await listKnownWorkspaces();
    const workspaceId = workspaces[0]?.workspaceId || DEFAULT_WORKSPACE_ID;
    return {
      workspaces,
      workspaceId,
      modules: await listWorkspaceModulesWithEffectiveState(workspaceId),
    };
  } catch (error) {
    console.error("[superadmin/workspaces] ошибка загрузки из БД", error);
    return null;
  }
}

export default async function SuperadminWorkspacesPage() {
  if (!isAnyAdminAuthConfigured()) {
    return <SectionDenied text={LOGIN_NOT_CONFIGURED} />;
  }

  const session = verifyPasswordSessionToken((await cookies()).get(AGENT_ADMIN_COOKIE)?.value);
  if (!session) {
    redirect("/login");
  }

  if (!isPlatformAdminAuthConfigured() || !isPlatformAdminSession(session)) {
    return (
      <SectionDenied
        text="Рабочие пространства открыты только администратору платформы."
        href="/?hub=1"
        link="На главную"
      />
    );
  }

  const initial = await loadInitial();
  if (!initial) {
    return (
      <SectionDenied
        text="База данных не отвечает, список пространств не загружен."
        href="/superadmin/workspaces"
        link="Попробовать ещё раз"
      />
    );
  }

  return (
    <div className={`mcat mads mstool ${medeo.variable}`}>
      <SuperadminHeader active="/superadmin/workspaces" />
      <main className="mcat-wrap mads-main">
        <div className="mads-title">
          <div>
            <h1>Рабочие пространства</h1>
            <p>Какие модули включены у каждого клиента. Вы вошли как {session.email}</p>
          </div>
        </div>
        <SuperadminWorkspacesPanel
          initialWorkspaces={initial.workspaces}
          initialWorkspaceId={initial.workspaceId}
          initialModules={initial.modules}
        />
      </main>
    </div>
  );
}
