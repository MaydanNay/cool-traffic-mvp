import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const VALID_STAGES = new Set(["new", "in_progress", "qualified", "won", "lost"]);

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.error }, { status: csrf.status });
  }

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
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Недостаточно прав для изменения статуса заявки" },
      { status: 403 }
    );
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "capi_analytics",
    { fallback: true }
  );
  if (!enabled) {
    return NextResponse.json(
      { error: "Продукт «Сквозная аналитика и Meta CAPI» отключён для этого workspace" },
      { status: 403 }
    );
  }

  const stage = typeof record.stage === "string" ? record.stage.trim() : "";
  if (!VALID_STAGES.has(stage)) {
    return NextResponse.json(
      { error: "Некорректный stage (допустимы: new, in_progress, qualified, won, lost)" },
      { status: 400 }
    );
  }

  const value =
    typeof record.value === "number" && Number.isFinite(record.value) && record.value >= 0
      ? record.value
      : undefined;

  const { id } = await context.params;
  if (!/^\d+$/.test(id)) {
    return NextResponse.json({ error: "Некорректный id заявки" }, { status: 400 });
  }

  const wsQs = `?workspace_id=${encodeURIComponent(auth.actor.workspaceId)}`;
  const res = await callCoolTrafficApi(`/analytics/leads/${encodeURIComponent(id)}${wsQs}`, {
    method: "PATCH",
    body: {
      stage,
      value,
      currency: "KZT",
    },
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
