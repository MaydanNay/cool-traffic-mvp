import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getAdminClientProfile } from "@/lib/client-profile";
import { buildServiceContractPayload } from "@/lib/client-profile-export";
import {
  DEFAULT_WORKSPACE_ID,
  normalizeWorkspaceId,
} from "@/lib/workspace-modules";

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

function getExpectedInternalKey(): string {
  return (
    process.env.INTERNAL_API_KEY?.trim() ||
    process.env.CRM_OUTBOX_CRON_KEY?.trim() ||
    ""
  );
}

function authorizeInternalRequest(
  request: Request
): { ok: true } | { ok: false; status: number; error: string } {
  const expected = getExpectedInternalKey();
  if (!expected) {
    return {
      ok: false,
      status: 403,
      error: "INTERNAL_API_KEY / CRM_OUTBOX_CRON_KEY не настроен",
    };
  }

  const authHeader = request.headers.get("authorization") || "";
  const bearer = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : "";
  const apiKey = request.headers.get("x-api-key")?.trim() || "";
  const provided = apiKey || bearer;

  if (!provided) {
    return {
      ok: false,
      status: 401,
      error: "Требуется X-API-Key или Bearer token",
    };
  }
  if (!timingSafeEqualString(provided, expected)) {
    return { ok: false, status: 403, error: "Неверный ключ доступа" };
  }
  return { ok: true };
}

/**
 * Внутренний API профиля клиента для других сервисов (cool-traffic-mvp, autopost, voice).
 * Возвращает только безопасный контракт без adminNotes, secretsChecklist и _invite.
 */
export async function GET(request: Request) {
  const auth = authorizeInternalRequest(request);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  const url = new URL(request.url);
  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(
      url.searchParams.get("workspaceId") || DEFAULT_WORKSPACE_ID
    );
  } catch (error) {
    return jsonResponse(
      { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
      400
    );
  }

  const dto = await getAdminClientProfile(workspaceId);
  return jsonResponse({
    ok: true,
    profile: buildServiceContractPayload(dto.workspaceId, dto.profile, dto.updatedAt),
  });
}
