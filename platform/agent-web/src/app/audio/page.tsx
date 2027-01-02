import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AudioAnalysisPanel from "@/components/AudioAnalysisPanel";
import HubHeader from "@/components/HubHeader";
import SectionDenied, { LOGIN_NOT_CONFIGURED } from "@/components/SectionDenied";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { listAudioAnalyses } from "@/lib/audio-analysis-service";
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
import "../ads/tool.css";
import "./audio.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return { title: `AI-анализ аудио · ${brand.name}` };
}

export default async function AudioAnalysisPage() {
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
    return <SectionDenied text="Нет доступа к разделу «AI-анализ аудио»." href="/?hub=1" link="На главную" />;
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.audio.enabled) {
    return (
      <SectionDenied
        text="Продукт «AI-анализ аудио и встреч» не подключён."
        href="/?hub=1"
        link="На главную"
      />
    );
  }

  let initialRecords: Awaited<ReturnType<typeof listAudioAnalyses>> = [];
  try {
    initialRecords = await listAudioAnalyses(resolved.workspaceId);
  } catch (err) {
    console.error("[audio] ошибка загрузки списка записей", err);
  }

  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));

  return (
    <div className={`mcat mads maudit mteam ${medeo.variable}`}>
      <HubHeader
        brand={brand}
        userEmail={session.email}
        isAdmin={resolved.role === "admin"}
        isPlatformAdmin={resolved.isPlatformAdmin}
      />
      <main className="mcat-wrap mads-main">
        <div className="mads-title">
          <div>
            <h1>AI-анализ аудио и встреч</h1>
            <p>Локальная расшифровка RU/KK на сервере, резюме, задачи со сроками и разбор диалогов</p>
          </div>
        </div>
        <AudioAnalysisPanel
          workspaceId={resolved.workspaceId}
          role={resolved.role}
          initialRecords={initialRecords}
        />
      </main>
    </div>
  );
}
