import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  getReputationConfig,
  toPublicReputationConfig,
  updateReputationConfig,
} from "@/lib/reputation-service";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isTelegramBotConfiguredForCalls } from "@/lib/sales-call-webhook-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const MAX_SETTINGS_JSON_BYTES = 16 * 1024;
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
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);
  if (auth.actor.role !== "admin") {
    return jsonResponse({ error: "Настройки AI-репутации доступны только admin тенанта" }, 403);
  }

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      403
    );
  }

  const cfg = await getReputationConfig(auth.actor.workspaceId);
  return jsonResponse({
    workspaceId: auth.actor.workspaceId,
    config: toPublicReputationConfig(cfg),
    telegramBotConfigured: isTelegramBotConfiguredForCalls(),
  });
}

export async function PUT(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status);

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
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);
  if (auth.actor.role !== "admin") {
    return jsonResponse({ error: "Изменять настройки AI-репутации может только admin тенанта" }, 403);
  }

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      403
    );
  }

  const updated = await updateReputationConfig({
    workspaceId: auth.actor.workspaceId,
    actorEmail: auth.actor.email,
    patch: {
      brandName: typeof rec.brandName === "string" ? rec.brandName : undefined,
      welcomeQuestion: typeof rec.welcomeQuestion === "string" ? rec.welcomeQuestion : undefined,
      positiveMinRating:
        rec.positiveMinRating !== undefined ? Number(rec.positiveMinRating) : undefined,
      twoGisUrl:
        rec.twoGisUrl === null || typeof rec.twoGisUrl === "string"
          ? (rec.twoGisUrl as string | null)
          : undefined,
      googleMapsUrl:
        rec.googleMapsUrl === null || typeof rec.googleMapsUrl === "string"
          ? (rec.googleMapsUrl as string | null)
          : undefined,
      yandexMapsUrl:
        rec.yandexMapsUrl === null || typeof rec.yandexMapsUrl === "string"
          ? (rec.yandexMapsUrl as string | null)
          : undefined,
      autoSendOnCrmWon:
        typeof rec.autoSendOnCrmWon === "boolean" ? rec.autoSendOnCrmWon : undefined,
      whatsappChannel: typeof rec.whatsappChannel === "string" ? rec.whatsappChannel : undefined,
      whatsappTemplate: typeof rec.whatsappTemplate === "string" ? rec.whatsappTemplate : undefined,
      telegramAlertsEnabled:
        typeof rec.telegramAlertsEnabled === "boolean" ? rec.telegramAlertsEnabled : undefined,
      telegramChatId:
        rec.telegramChatId === null || typeof rec.telegramChatId === "string"
          ? (rec.telegramChatId as string | null)
          : undefined,
      webhookEnabled: typeof rec.webhookEnabled === "boolean" ? rec.webhookEnabled : undefined,
    },
    rotateSecret: Boolean(rec.rotateSecret),
  });

  return jsonResponse({
    ok: true,
    config: updated.config,
    ...(updated.generatedSecret ? { generatedSecret: updated.generatedSecret } : {}),
    telegramBotConfigured: isTelegramBotConfiguredForCalls(),
  });
}
