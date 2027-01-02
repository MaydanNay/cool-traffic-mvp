import { NextResponse } from "next/server";
import { flushCrmOutbox } from "@/lib/crm-integrations";
import {
  checkVoiceWebhookRateLimit,
  getVoiceSalesConfig,
  processVoiceSalesWebhook,
  verifyVoiceSalesWebhookSignature,
} from "@/lib/integrations/voice-sales";
import { isWorkspaceModuleEnabled, normalizeWorkspaceId } from "@/lib/workspace-modules";

const MAX_WEBHOOK_BYTES = 256 * 1024;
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

/** Читает тело не дальше лимита; null, если оно больше. */
async function readBodyLimited(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_WEBHOOK_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
}

/**
 * Принимает подписанный вебхук call.finished от сервиса mimora_voice.
 */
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

  const enabled = await isWorkspaceModuleEnabled(workspaceId, "ai_voice_sales", {
    fallback: Boolean((process.env.VOICE_SALES_URL || "").trim()),
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-обзвона (ai_voice_sales) отключён для этого workspace" },
      403
    );
  }

  const config = await getVoiceSalesConfig(workspaceId);
  if (!config.webhookSecret) {
    return jsonResponse(
      { error: "Секрет вебхука AI-обзвона не настроен" },
      503
    );
  }

  const rawText = await readBodyLimited(request);
  if (rawText === null) {
    // Остаток тела не дочитан, поэтому соединение нельзя использовать повторно
    return jsonResponse({ error: "Слишком большой размер JSON-запроса" }, 413, { Connection: "close" });
  }

  if (!verifyVoiceSalesWebhookSignature(rawText, config.webhookSecret, request)) {
    return jsonResponse({ error: "Неверная подпись вебхука" }, 401);
  }

  // После подписи: чужие запросы не должны расходовать лимит сервиса
  const rl = checkVoiceWebhookRateLimit(workspaceId);
  if (!rl.allowed) {
    return jsonResponse(
      { error: "Превышен лимит входящих вебхуков" },
      429,
      { "Retry-After": String(rl.retryAfterSec) }
    );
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
    const res = await processVoiceSalesWebhook({
      workspaceId,
      rawPayload: parsed as Record<string, unknown>,
      config,
    });
    if (res.stageChangedTo) {
      void flushCrmOutbox();
    }
    return jsonResponse(res, 200);
  } catch (error) {
    console.error("[api/webhooks/voice POST] ошибка", {
      workspaceId,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось обработать итог звонка" }, 500);
  }
}
