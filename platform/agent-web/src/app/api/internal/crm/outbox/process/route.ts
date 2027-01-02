import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { processCrmOutboxBatch } from "@/lib/crm-integrations";
import { normalizeWorkspaceId } from "@/lib/workspace-modules";

function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function getExpectedCronKey(): string {
  return (
    process.env.CRM_OUTBOX_CRON_KEY?.trim() ||
    process.env.INTERNAL_API_KEY?.trim() ||
    ""
  );
}

function authorizeInternalCron(request: Request):
  | { ok: true }
  | { ok: false; status: number; error: string } {
  const expected = getExpectedCronKey();
  if (!expected) {
    return {
      ok: false,
      status: 403,
      error: "CRM_OUTBOX_CRON_KEY / INTERNAL_API_KEY не настроен",
    };
  }

  const authHeader = request.headers.get("authorization") || "";
  const bearer = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : "";
  const apiKey = request.headers.get("x-api-key")?.trim() || "";
  const provided = apiKey || bearer;

  if (!provided) {
    return { ok: false, status: 401, error: "Требуется X-API-Key или Bearer token" };
  }
  if (!timingSafeEqualString(provided, expected)) {
    return { ok: false, status: 403, error: "Неверный ключ доступа" };
  }
  return { ok: true };
}

export async function POST(request: Request) {
  const auth = authorizeInternalCron(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let limit: number | undefined;
  let workspaceId: string | undefined;

  const raw = await request.text().catch(() => "");
  if (raw.trim()) {
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Ожидается JSON-объект" }, { status: 400 });
    }
    const record = body as Record<string, unknown>;
    if (typeof record.limit === "number" && Number.isFinite(record.limit)) {
      limit = record.limit;
    }
    if (typeof record.workspaceId === "string" && record.workspaceId.trim()) {
      try {
        workspaceId = normalizeWorkspaceId(record.workspaceId);
      } catch (error) {
        return NextResponse.json(
          { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
          { status: 400 }
        );
      }
    }
  }

  const stats = await processCrmOutboxBatch({ limit, workspaceId });
  return NextResponse.json({ ok: true, ...stats });
}
