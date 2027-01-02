import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  processQueuedCallAudits,
  sendCallAuditDailyDigest,
} from "@/lib/sales-call-webhook-service";
import { isWorkspaceModuleEnabled, normalizeWorkspaceId } from "@/lib/workspace-modules";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function authorizeServiceToken(
  request: Request
): { ok: true } | { ok: false; status: number; error: string } {
  const expected =
    process.env.CRM_SERVICE_TOKEN?.trim() ||
    process.env.AGENT_API_KEY?.trim() ||
    "";
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: "CRM_SERVICE_TOKEN / AGENT_API_KEY не настроен",
    };
  }

  const authHeader = request.headers.get("authorization") || "";
  const provided = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : "";
  if (!provided) {
    return { ok: false, status: 401, error: "Требуется Authorization: Bearer" };
  }
  if (!timingSafeEqualString(provided, expected)) {
    return { ok: false, status: 403, error: "Неверный сервисный токен" };
  }
  return { ok: true };
}

export async function POST(request: Request) {
  const auth = authorizeServiceToken(request);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  let body: Record<string, unknown> = {};
  const raw = await request.text().catch(() => "");
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return jsonResponse({ error: "Некорректный JSON" }, 400);
    }
  }

  const mode = typeof body.mode === "string" ? body.mode.trim() : "queue";
  let workspaceId: string | undefined;
  if (typeof body.workspaceId === "string" && body.workspaceId.trim()) {
    try {
      workspaceId = normalizeWorkspaceId(body.workspaceId);
    } catch (error) {
      return jsonResponse(
        { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
        400
      );
    }
  }

  try {
    if (mode === "digest") {
      if (!workspaceId) {
        return jsonResponse({ error: "Для mode=digest требуется workspaceId" }, 400);
      }
      const enabled = await isWorkspaceModuleEnabled(workspaceId, "sales_ai_audit", {
        fallback: false,
      });
      if (!enabled) {
        return jsonResponse({ error: "Модуль sales_ai_audit отключён" }, 403);
      }
      const hours = body.hours !== undefined ? Number(body.hours) : 24;
      const digest = await sendCallAuditDailyDigest({
        workspaceId,
        hours: Number.isFinite(hours) ? hours : 24,
      });
      if (!digest.ok) {
        return jsonResponse({ error: digest.error }, digest.status);
      }
      return jsonResponse({ ok: true, mode, digest });
    }

    if (mode === "queue") {
      const limitNum = body.limit !== undefined ? Number(body.limit) : 5;
      const result = await processQueuedCallAudits({
        workspaceId,
        limit: Number.isFinite(limitNum) ? limitNum : 5,
      });
      return jsonResponse({ ok: true, mode, result });
    }

    return jsonResponse({ error: "Неизвестный режим (допустимы queue, digest)" }, 400);
  } catch (error) {
    console.error("[api/internal/crm/calls/process POST] ошибка", {
      mode,
      workspaceId: workspaceId || null,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось выполнить задачу" }, 500);
  }
}
