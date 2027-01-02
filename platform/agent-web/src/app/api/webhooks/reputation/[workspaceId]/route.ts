import { NextResponse } from "next/server";
import {
  checkReputationWebhookRateLimit,
  createReputationFromWebhook,
  getReputationConfig,
  verifyReputationWebhookSecret,
} from "@/lib/reputation-service";
import { isWorkspaceModuleEnabled, normalizeWorkspaceId } from "@/lib/workspace-modules";

const MAX_WEBHOOK_BYTES = 32 * 1024;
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

function extractSecret(request: Request): string {
  const h1 = request.headers.get("x-reputation-webhook-secret")?.trim();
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
    return url.searchParams.get("secret")?.trim() || url.searchParams.get("token")?.trim() || "";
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

  const enabled = await isWorkspaceModuleEnabled(workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      403
    );
  }

  const cfg = await getReputationConfig(workspaceId);
  if (!cfg.webhookSecretSha256) {
    return jsonResponse({ error: "Секрет вебхука репутации не настроен" }, 503);
  }

  const provided = extractSecret(request);
  if (!provided || !verifyReputationWebhookSecret(cfg.webhookSecretSha256, provided)) {
    return jsonResponse({ error: "Неверный секрет вебхука" }, 401);
  }

  if (!cfg.webhookEnabled) {
    return jsonResponse({ error: "Приём вебхуков AI-репутации выключен" }, 403);
  }

  const rl = checkReputationWebhookRateLimit(workspaceId);
  if (!rl.allowed) {
    return jsonResponse(
      { error: "Превышен лимит входящих вебхуков" },
      429,
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  const rawText = await request.text().catch(() => "");
  if (Buffer.byteLength(rawText, "utf8") > MAX_WEBHOOK_BYTES) {
    return jsonResponse({ error: "Слишком большой размер JSON-запроса" }, 413);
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

  try {
    const res = await createReputationFromWebhook({
      workspaceId,
      rawPayload: parsed as Record<string, unknown>,
      config: cfg,
    });
    return jsonResponse(res, res.duplicate ? 200 : 201);
  } catch (error) {
    console.error("[api/webhooks/reputation POST] ошибка", {
      workspaceId,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось создать запрос отзыва" }, 500);
  }
}
