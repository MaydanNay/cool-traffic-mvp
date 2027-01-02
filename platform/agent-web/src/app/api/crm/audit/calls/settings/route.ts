import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import {
  getCallQueueStats,
  getCallWebhookConfig,
  isTelegramBotConfiguredForCalls,
  toPublicCallWebhookConfig,
  updateCallWebhookConfig,
} from "@/lib/sales-call-webhook-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const MAX_SETTINGS_JSON_BYTES = 16 * 1024; // 16 КБ

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }
  if (auth.actor.role !== "admin") {
    return jsonResponse(
      { error: "Настройки автоприёма звонков доступны только admin тенанта" },
      403
    );
  }

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "sales_ai_audit", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-аудита (sales_ai_audit) отключён для этого workspace" },
      403
    );
  }

  const [cfg, queueStats] = await Promise.all([
    getCallWebhookConfig(auth.actor.workspaceId),
    getCallQueueStats(auth.actor.workspaceId),
  ]);

  return jsonResponse({
    workspaceId: auth.actor.workspaceId,
    config: toPublicCallWebhookConfig(cfg),
    queueStats,
    telegramBotConfigured: isTelegramBotConfiguredForCalls(),
  });
}

export async function PUT(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, csrf.status);
  }

  const rawText = await request.text().catch(() => "");
  if (Buffer.byteLength(rawText, "utf8") > MAX_SETTINGS_JSON_BYTES) {
    return jsonResponse({ error: "Слишком большой размер JSON-запроса" }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }

  const rec = body as Record<string, unknown>;
  const auth = await authorizeCrmFromRequest(
    request,
    typeof rec.workspaceId === "string" ? rec.workspaceId : null
  );
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }
  if (auth.actor.role !== "admin") {
    return jsonResponse(
      { error: "Изменять настройки автоприёма звонков может только admin тенанта" },
      403
    );
  }

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "sales_ai_audit", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-аудита (sales_ai_audit) отключён для этого workspace" },
      403
    );
  }

  try {
    const updated = await updateCallWebhookConfig({
      workspaceId: auth.actor.workspaceId,
      actorEmail: auth.actor.email,
      patch: {
        enabled: typeof rec.enabled === "boolean" ? rec.enabled : undefined,
        defaultPreset: typeof rec.defaultPreset === "string" ? rec.defaultPreset : undefined,
        defaultDealKzt: rec.defaultDealKzt,
        allowedRecordingHosts: rec.allowedRecordingHosts,
        telegramAlertsEnabled:
          typeof rec.telegramAlertsEnabled === "boolean"
            ? rec.telegramAlertsEnabled
            : undefined,
        telegramChatId:
          rec.telegramChatId === null || typeof rec.telegramChatId === "string"
            ? (rec.telegramChatId as string | null)
            : undefined,
        alertScoreThreshold:
          rec.alertScoreThreshold !== undefined ? Number(rec.alertScoreThreshold) : undefined,
        dailyDigestEnabled:
          typeof rec.dailyDigestEnabled === "boolean" ? rec.dailyDigestEnabled : undefined,
        dailyDigestTime:
          typeof rec.dailyDigestTime === "string" ? rec.dailyDigestTime : undefined,
        dailyDigestTimezone:
          typeof rec.dailyDigestTimezone === "string" ? rec.dailyDigestTimezone : undefined,
      },
      rotateSecret: Boolean(rec.rotateSecret),
    });

    const queueStats = await getCallQueueStats(auth.actor.workspaceId);
    return jsonResponse({
      ok: true,
      config: updated.config,
      ...(updated.generatedSecret ? { generatedSecret: updated.generatedSecret } : {}),
      queueStats,
      telegramBotConfigured: isTelegramBotConfiguredForCalls(),
    });
  } catch (error) {
    console.error("[api/crm/audit/calls/settings PUT] ошибка сохранения", {
      workspaceId: auth.actor.workspaceId,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось сохранить настройки" }, 500);
  }
}
