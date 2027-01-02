import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  generateStandupDigest,
  listStandupDigestsForActor,
  type StandupDigestType,
} from "@/lib/standup-digest-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const ALLOWED_TYPES = new Set<StandupDigestType>(["monday", "friday", "manual"]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const res = await listStandupDigestsForActor(auth.actor);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  const calendarEnabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "google_calendar_sync",
    { fallback: false }
  );

  return NextResponse.json({
    workspaceId: auth.actor.workspaceId,
    calendarEnabled,
    digests: res.digests,
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const auth = await authorizeCrmFromRequest(
    request,
    typeof record.workspaceId === "string" ? record.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Генерировать сводку планёрки может только admin тенанта" },
      { status: 403 }
    );
  }

  const digestType =
    typeof record.digestType === "string" && ALLOWED_TYPES.has(record.digestType as StandupDigestType)
      ? (record.digestType as StandupDigestType)
      : "manual";

  const periodFrom =
    typeof record.periodFrom === "string" && record.periodFrom.trim()
      ? new Date(record.periodFrom)
      : undefined;
  const periodTo =
    typeof record.periodTo === "string" && record.periodTo.trim()
      ? new Date(record.periodTo)
      : undefined;

  if (
    (periodFrom && Number.isNaN(periodFrom.getTime())) ||
    (periodTo && Number.isNaN(periodTo.getTime()))
  ) {
    return NextResponse.json({ error: "Некорректные даты периода" }, { status: 400 });
  }

  const digest = await generateStandupDigest({
    workspaceId: auth.actor.workspaceId,
    digestType,
    periodFrom,
    periodTo,
    generatedById: auth.actor.userId,
  });

  return NextResponse.json({ ok: true, digest }, { status: 201 });
}
