import { NextResponse } from "next/server";
import {
  checkCallWebhookRateLimit,
  enqueueIncomingCallWebhook,
  getCallWebhookConfig,
  parseIncomingCallWebhookPayload,
  processQueuedCallAudits,
  verifyCallWebhookSecret,
} from "@/lib/sales-call-webhook-service";
import { isWorkspaceModuleEnabled, normalizeWorkspaceId } from "@/lib/workspace-modules";

const MAX_WEBHOOK_BYTES = 64 * 1024; // 64 КБ

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200, extra?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { ...SECURITY_HEADERS, ...extra },
  });
}

function extractWebhookSecret(request: Request): string {
  const h1 = request.headers.get("x-call-webhook-secret")?.trim();
  if (h1) return h1;

  const h2 = request.headers.get("x-webhook-secret")?.trim();
  if (h2) return h2;

  const authHeader = request.headers.get("authorization")?.trim() || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  try {
    const url = new URL(request.url);
    return (
      url.searchParams.get("secret")?.trim() ||
      url.searchParams.get("token")?.trim() ||
      ""
    );
  } catch {
    return "";
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> }
) {
  const { workspaceId: rawWs } = await context.params;
  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(rawWs);
  } catch (error) {
    return jsonResponse(
      { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
      400
    );
  }

  const moduleEnabled = await isWorkspaceModuleEnabled(workspaceId, "sales_ai_audit", {
    fallback: false,
  });
  if (!moduleEnabled) {
    return jsonResponse(
      { error: "Модуль AI-аудита (sales_ai_audit) отключён для этого workspace" },
      403
    );
  }

  const config = await getCallWebhookConfig(workspaceId);
  if (!config.secretSha256) {
    return jsonResponse(
      { error: "Секрет вебхука звонков не настроен" },
      503
    );
  }

  const providedSecret = extractWebhookSecret(request);
  if (!providedSecret || !verifyCallWebhookSecret(config.secretSha256, providedSecret)) {
    return jsonResponse({ error: "Неверный секрет вебхука" }, 401);
  }

  if (!config.enabled) {
    return jsonResponse({ error: "Автоприём звонков выключен в настройках" }, 403);
  }

  const rl = checkCallWebhookRateLimit(workspaceId);
  if (!rl.allowed) {
    return jsonResponse(
      { error: "Превышен лимит входящих вебхуков звонков" },
      429,
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let rawPayload: Record<string, unknown> = {};

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const rawText = await request.text().catch(() => "");
    if (Buffer.byteLength(rawText, "utf8") > MAX_WEBHOOK_BYTES) {
      return jsonResponse({ error: "Слишком большой размер запроса (макс. 64 КБ)" }, 413);
    }
    const params = new URLSearchParams(rawText);
    for (const [k, v] of params.entries()) {
      const lower = k.toLowerCase();
      if (lower === "secret" || lower === "token" || lower === "auth[application_token]") {
        continue;
      }
      if (v.trim()) rawPayload[k] = v.trim();
    }
  } else if (contentType.includes("multipart/form-data")) {
    const cl = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(cl) && cl > MAX_WEBHOOK_BYTES) {
      return jsonResponse({ error: "Слишком большой размер запроса (макс. 64 КБ)" }, 413);
    }
    const form = await request.formData().catch(() => null);
    if (!form) {
      return jsonResponse({ error: "Некорректные данные формы" }, 400);
    }
    for (const [k, v] of form.entries()) {
      const lower = k.toLowerCase();
      if (lower === "secret" || lower === "token") continue;
      if (typeof v === "string" && v.trim()) rawPayload[k] = v.trim();
    }
  } else {
    const rawText = await request.text().catch(() => "");
    if (Buffer.byteLength(rawText, "utf8") > MAX_WEBHOOK_BYTES) {
      return jsonResponse({ error: "Слишком большой размер JSON-запроса (макс. 64 КБ)" }, 413);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return jsonResponse({ error: "Некорректный JSON" }, 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "Некорректный JSON" }, 400);
    }
    rawPayload = parsed as Record<string, unknown>;
  }

  const url = new URL(request.url);
  const providerHint = url.searchParams.get("provider");
  const parsed = parseIncomingCallWebhookPayload(rawPayload, providerHint);
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, parsed.status);
  }

  try {
    const queued = await enqueueIncomingCallWebhook({
      workspaceId,
      incoming: parsed.data,
      config,
    });

    if (queued.duplicate) {
      return jsonResponse({
        ok: true,
        duplicate: true,
        callId: queued.callId,
      });
    }

    // Неблокирующий быстрый запуск обработки очереди (вне тестового раннера)
    if (!process.env.VITEST) {
      setTimeout(() => {
        void processQueuedCallAudits({ workspaceId, limit: 3 }).catch(() => {});
      }, 100).unref?.();
    }

    return jsonResponse(
      {
        ok: true,
        queued: true,
        duplicate: false,
        callId: queued.callId,
      },
      202
    );
  } catch (error) {
    console.error("[api/webhooks/calls POST] ошибка постановки звонка в очередь", {
      workspaceId,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось принять звонок в обработку" }, 500);
  }
}
