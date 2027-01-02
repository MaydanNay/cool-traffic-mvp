import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  DEMO_CALL_TRANSCRIPT_SAMPLE,
  verifyCookieRequestOrigin,
} from "@/lib/sales-call-audit-service";
import {
  enqueueIncomingCallWebhook,
  getCallQueueStats,
  getCallWebhookConfig,
  processQueuedCallAudits,
  retryFailedCallAuditForActor,
  sendCallAuditDailyDigest,
} from "@/lib/sales-call-webhook-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const MAX_ACTION_JSON_BYTES = 16 * 1024;

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

export async function POST(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, csrf.status);
  }

  const rawText = await request.text().catch(() => "");
  if (Buffer.byteLength(rawText, "utf8") > MAX_ACTION_JSON_BYTES) {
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
      { error: "Действия с очередью звонков доступны только admin тенанта" },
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

  const action = typeof rec.action === "string" ? rec.action.trim() : "";

  try {
    if (action === "process_queue") {
      const result = await processQueuedCallAudits({
        workspaceId: auth.actor.workspaceId,
        limit: 5,
      });
      const queueStats = await getCallQueueStats(auth.actor.workspaceId);
      return jsonResponse({ ok: true, result, queueStats });
    }

    if (action === "retry_call") {
      const callId = typeof rec.callId === "string" ? rec.callId.trim() : "";
      if (!callId) {
        return jsonResponse({ error: "Не указан callId" }, 400);
      }
      const retryRes = await retryFailedCallAuditForActor(auth.actor, callId);
      if (!retryRes.ok) {
        return jsonResponse({ error: retryRes.error }, retryRes.status);
      }
      const result = await processQueuedCallAudits({
        workspaceId: auth.actor.workspaceId,
        limit: 3,
      });
      const queueStats = await getCallQueueStats(auth.actor.workspaceId);
      return jsonResponse({ ok: true, result, queueStats });
    }

    if (action === "test_webhook") {
      const cfg = await getCallWebhookConfig(auth.actor.workspaceId);
      const queued = await enqueueIncomingCallWebhook({
        workspaceId: auth.actor.workspaceId,
        config: cfg,
        uploadedById: auth.actor.userId,
        incoming: {
          source: "webhook",
          externalCallId: null,
          recordingUrl: null,
          transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE,
          managerId: null,
          managerEmail: null,
          managerName: "Тест вебхука (демо)",
          managerExternalId: null,
          clientLabel: "Тестовый звонок из очереди",
          dealId: null,
          durationSec: 65,
          estimatedDealKzt: cfg.defaultDealKzt ?? 250000,
          checklistPreset: "clinic",
        },
      });
      const result = await processQueuedCallAudits({
        workspaceId: auth.actor.workspaceId,
        limit: 3,
      });
      const queueStats = await getCallQueueStats(auth.actor.workspaceId);
      return jsonResponse({
        ok: true,
        callId: queued.callId,
        result,
        queueStats,
      });
    }

    if (action === "send_digest") {
      const hours = rec.hours !== undefined ? Number(rec.hours) : 24;
      const digest = await sendCallAuditDailyDigest({
        workspaceId: auth.actor.workspaceId,
        hours: Number.isFinite(hours) ? hours : 24,
      });
      if (!digest.ok) {
        return jsonResponse({ error: digest.error }, digest.status);
      }
      return jsonResponse({ ok: true, digest });
    }

    return jsonResponse({ error: "Неизвестное действие" }, 400);
  } catch (error) {
    console.error("[api/crm/audit/calls/actions POST] ошибка", {
      workspaceId: auth.actor.workspaceId,
      action,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось выполнить действие" }, 500);
  }
}
