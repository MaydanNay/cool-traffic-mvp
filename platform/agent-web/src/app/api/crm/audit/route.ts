import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  listSalesAuditRunsForActor,
  runSalesAudit,
} from "@/lib/sales-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "sales_ai_audit",
    { fallback: false }
  );
  if (!enabled) {
    return NextResponse.json(
      { error: "Модуль ИИ-аудита (sales_ai_audit) отключён для этого workspace" },
      { status: 403 }
    );
  }

  const res = await listSalesAuditRunsForActor(auth.actor, {
    managerId: url.searchParams.get("managerId"),
  });
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json({ workspaceId: auth.actor.workspaceId, runs: res.runs });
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
      { error: "Запускать ИИ-аудит может только admin тенанта" },
      { status: 403 }
    );
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "sales_ai_audit",
    { fallback: false }
  );
  if (!enabled) {
    return NextResponse.json(
      { error: "Модуль ИИ-аудита (sales_ai_audit) отключён для этого workspace" },
      { status: 403 }
    );
  }

  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const periodFrom =
    typeof record.periodFrom === "string" && record.periodFrom.trim()
      ? new Date(record.periodFrom)
      : defaultFrom;
  const periodTo =
    typeof record.periodTo === "string" && record.periodTo.trim()
      ? new Date(record.periodTo)
      : now;

  if (Number.isNaN(periodFrom.getTime()) || Number.isNaN(periodTo.getTime())) {
    return NextResponse.json({ error: "Некорректный формат дат периода" }, { status: 400 });
  }

  const managerId =
    typeof record.managerId === "string" && record.managerId.trim()
      ? record.managerId.trim()
      : null;

  const run = await runSalesAudit({
    actor: auth.actor,
    periodFrom,
    periodTo,
    managerId,
  });

  return NextResponse.json({ ok: true, run }, { status: 201 });
}
