import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { getBitrixPortalConfig, isBitrixEnabled } from "@/lib/integrations/crm/bitrix24";
import { resolveGoogleServiceAccountCreds } from "@/lib/integrations/google/service-account";
import { INTEGRATION_REGISTRY } from "@/lib/integrations/registry";
import { areWazzupCredentialsConfigured } from "@/lib/integrations/meta/wazzup";
import { areWhatsAppCredentialsConfigured } from "@/lib/integrations/meta/whatsapp";
import { getTelegramTrackerConfig } from "@/lib/integrations/telegram/telegram-task-tracker";
import {
  getWebLeadWebhookConfig,
  processWebLeadWebhook,
  type WebLeadPreferredChannel,
} from "@/lib/integrations/web/web-lead-webhook";
import { prisma } from "@/lib/prisma";
import {
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
  setWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

function resolvePublicBaseUrl(request: Request): string {
  const configured =
    process.env.AGENT_PUBLIC_URL?.trim() ||
    process.env.AGENT_WEB_PUBLIC_URL?.trim() ||
    "";
  if (configured) return configured.replace(/\/+$/, "").replace(/\/admin$/, "");

  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  if (host) return `${proto}://${host.split(",")[0].trim()}`;
  return "http://localhost:3003";
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Центр интеграций доступен только администратору" },
      { status: 403 }
    );
  }

  const wsId = auth.actor.workspaceId;
  const baseUrl = resolvePublicBaseUrl(request);

  const [
    webLeadCfg,
    calEnabled,
    calCfg,
    tgCfg,
    amoModEnabled,
    bitrixEnabled,
    bitrixCfg,
    bridgeEnabled,
    pendingOutbox,
    failedOutbox,
  ] = await Promise.all([
    getWebLeadWebhookConfig(wsId),
    isWorkspaceModuleEnabled(wsId, "google_calendar_sync", { fallback: false }),
    getWorkspaceModuleConfig(wsId, "google_calendar_sync"),
    getTelegramTrackerConfig(wsId),
    isWorkspaceModuleEnabled(wsId, "amocrm_sync", {
      fallback: (process.env.AMO_ENABLED || "").trim().toLowerCase() === "true",
    }),
    isBitrixEnabled(wsId),
    getBitrixPortalConfig(wsId),
    isWorkspaceModuleEnabled(wsId, "cool_traffic_bridge", { fallback: false }),
    prisma.crmOutbox.count({ where: { workspaceId: wsId, status: "pending" } }).catch(() => 0),
    prisma.crmOutbox.count({ where: { workspaceId: wsId, status: "failed" } }).catch(() => 0),
  ]);

  // Как при отправке в календарь: ключ может лежать и в настройках самого workspace
  const serviceAccountReady =
    [calCfg?.accessToken, calCfg?.access_token].some((t) => typeof t === "string" && t.trim() !== "") ||
    resolveGoogleServiceAccountCreds(calCfg) !== null;

  return NextResponse.json({
    ok: true,
    workspaceId: wsId,
    registry: INTEGRATION_REGISTRY,
    webLeadWebhook: {
      enabled: webLeadCfg.enabled,
      webhookUrl: `${baseUrl}/api/webhooks/leads/${encodeURIComponent(wsId)}`,
      hasSecret: Boolean(webLeadCfg.secretValue),
      secretEnvRef: webLeadCfg.secretEnvRef,
      autoGreetWhatsApp: webLeadCfg.autoGreetWhatsApp,
      greetingTemplate: webLeadCfg.greetingTemplate,
      preferredChannel: webLeadCfg.preferredChannel,
      whatsappReady: areWhatsAppCredentialsConfigured(),
      wazzupReady: areWazzupCredentialsConfigured(),
    },
    googleCalendar: {
      enabled: calEnabled,
      calendarId: typeof calCfg?.calendarId === "string" ? calCfg.calendarId : "",
      serviceAccountReady,
    },
    telegramTracker: {
      enabled: tgCfg.enabled,
      chatId: tgCfg.chatId || null,
      managerChatId: tgCfg.managerChatId || null,
      hasBotToken: Boolean(tgCfg.botToken),
      hasWebhookSecret: Boolean(
        process.env.TELEGRAM_TASKS_WEBHOOK_SECRET?.trim() ||
          process.env.TELEGRAM_WEBHOOK_SECRET?.trim()
      ),
      webhookPath: "/api/webhooks/telegram/tasks",
    },
    amocrm: {
      enabled: amoModEnabled || (process.env.AMO_ENABLED || "").trim().toLowerCase() === "true",
    },
    bitrix24: {
      enabled: bitrixEnabled,
      portalUrl: bitrixCfg.portalUrl,
      hasWebhookUrl: Boolean(bitrixCfg.webhookUrl),
      hasWebhookSecret: Boolean(process.env.BITRIX24_WEBHOOK_SECRET?.trim()),
      webhookPath: "/api/webhooks/bitrix",
    },
    adsBridge: {
      enabled: bridgeEnabled,
    },
    outbox: {
      webhookConfigured: Boolean(process.env.CRM_WEBHOOK_URL?.trim()),
      pendingCount: pendingOutbox,
      failedCount: failedOutbox,
    },
  });
}

export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const auth = await authorizeCrmFromRequest(
    request,
    typeof record.workspaceId === "string" ? record.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Изменять настройки интеграций может только администратор" },
      { status: 403 }
    );
  }

  const wsId = auth.actor.workspaceId;
  const moduleKey = typeof record.moduleKey === "string" ? record.moduleKey.trim() : "";

  if (moduleKey === "web_lead_webhook") {
    const existingCfg = (await getWorkspaceModuleConfig(wsId, "web_lead_webhook")) || {};
    const existingEnabled = await isWorkspaceModuleEnabled(wsId, "web_lead_webhook", {
      fallback: false,
    });
    const nextEnabled =
      typeof record.enabled === "boolean" ? record.enabled : existingEnabled;

    const rawChannel =
      typeof record.preferredChannel === "string" ? record.preferredChannel.trim() : "";
    const preferredChannel: WebLeadPreferredChannel | undefined =
      rawChannel === "wazzup" || rawChannel === "whatsapp" || rawChannel === "auto"
        ? rawChannel
        : undefined;

    const nextConfig: Record<string, unknown> = {
      ...existingCfg,
      ...(typeof record.autoGreetWhatsApp === "boolean"
        ? { autoGreetWhatsApp: record.autoGreetWhatsApp }
        : {}),
      ...(typeof record.greetingTemplate === "string"
        ? { greetingTemplate: record.greetingTemplate.trim().slice(0, 1000) }
        : {}),
      ...(preferredChannel !== undefined ? { preferredChannel } : {}),
    };

    const updated = await setWorkspaceModuleEnabled({
      workspaceId: wsId,
      moduleKey: "web_lead_webhook",
      enabled: nextEnabled,
      config: nextConfig,
      actor: auth.actor.userId,
    });

    return NextResponse.json({ ok: true, module: updated });
  }

  if (moduleKey === "google_calendar_sync") {
    const existingCfg = (await getWorkspaceModuleConfig(wsId, "google_calendar_sync")) || {};
    const existingEnabled = await isWorkspaceModuleEnabled(wsId, "google_calendar_sync", {
      fallback: false,
    });
    const nextEnabled =
      typeof record.enabled === "boolean" ? record.enabled : existingEnabled;

    const nextConfig: Record<string, unknown> = {
      ...existingCfg,
      ...(typeof record.calendarId === "string"
        ? { calendarId: record.calendarId.trim().slice(0, 200) || null }
        : {}),
    };

    const updated = await setWorkspaceModuleEnabled({
      workspaceId: wsId,
      moduleKey: "google_calendar_sync",
      enabled: nextEnabled,
      config: nextConfig,
      actor: auth.actor.userId,
    });

    return NextResponse.json({ ok: true, module: updated });
  }

  return NextResponse.json(
    { error: "Неподдерживаемый moduleKey (доступны: web_lead_webhook, google_calendar_sync)" },
    { status: 400 }
  );
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const auth = await authorizeCrmFromRequest(
    request,
    typeof record.workspaceId === "string" ? record.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Тестировать интеграции может только администратор" },
      { status: 403 }
    );
  }

  if (record.action === "test_web_lead") {
    try {
      const res = await processWebLeadWebhook({
        workspaceId: auth.actor.workspaceId,
        skipAutoGreet: true,
        rawPayload: {
          name: "Тестовая заявка с сайта",
          phone: "+77001234567",
          formname: "Проверка интеграции",
          utm_source: "test_center",
          tranid: `test-${Date.now()}`,
        },
      });
      if (res.testPing) {
        return NextResponse.json({ ok: true, testPing: true });
      }
      return NextResponse.json({
        ok: true,
        duplicate: res.duplicate,
        leadId: res.leadId,
        dealId: res.dealId,
      });
    } catch (error) {
      console.error("[crm/integrations/test_web_lead]", error);
      return NextResponse.json(
        { error: "Не удалось обработать тестовую заявку" },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
}
