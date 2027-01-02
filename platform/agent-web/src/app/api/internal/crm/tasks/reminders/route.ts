import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runTaskRemindersAndEscalations } from "@/lib/telegram-task-tracker";
import { runTeamRhythmTick } from "@/lib/team-rhythm";
import { listKnownWorkspaces, normalizeWorkspaceId } from "@/lib/workspace-modules";

function safeSecretEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function authorizeInternalCron(request: Request):
  | { ok: true }
  | { ok: false; status: number; error: string } {
  const expected =
    process.env.CRM_OUTBOX_CRON_KEY?.trim() ||
    process.env.INTERNAL_API_KEY?.trim() ||
    "";
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: "CRM_OUTBOX_CRON_KEY / INTERNAL_API_KEY не настроен",
    };
  }
  const xApiKey = request.headers.get("x-api-key")?.trim() || "";
  const authHeader = request.headers.get("authorization")?.trim() || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const provided = xApiKey || bearer;
  if (!provided || !safeSecretEqual(expected, provided)) {
    return { ok: false, status: 401, error: "Неверный cron-ключ" };
  }
  return { ok: true };
}

export async function POST(request: Request) {
  const auth = authorizeInternalCron(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let body: unknown = {};
  try {
    const raw = await request.text();
    if (raw.trim()) body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  let targetWorkspaceId: string | null = null;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if (typeof record.workspaceId === "string" && record.workspaceId.trim()) {
      try {
        targetWorkspaceId = normalizeWorkspaceId(record.workspaceId);
      } catch (error) {
        return NextResponse.json(
          { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
          { status: 400 }
        );
      }
    }
  }

  const workspaceIds = targetWorkspaceId
    ? [targetWorkspaceId]
    : (await listKnownWorkspaces()).map((w) => w.workspaceId);

  const results = [];
  for (const wsId of workspaceIds) {
    const res = await runTaskRemindersAndEscalations({ workspaceId: wsId });
    let rhythm: { spawnedTasks: number; pollSent: boolean; errors: string[] } | undefined;
    try {
      rhythm = await runTeamRhythmTick({ workspaceId: wsId });
    } catch {
      // Ошибка ритма не должна блокировать напоминания по задачам.
    }
    results.push({ workspaceId: wsId, ...res, ...(rhythm ? { rhythm } : {}) });
  }

  return NextResponse.json({ ok: true, results });
}
