import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

export async function POST(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.error }, { status: csrf.status });
  }

  let body: Record<string, unknown> = {};
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as Record<string, unknown>;
    }
  } catch {
    body = {};
  }

  const auth = await authorizeCrmFromRequest(
    request,
    typeof body.workspaceId === "string" ? body.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Недостаточно прав для запуска синхронизации Meta CAPI" },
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

  const projectId =
    typeof body.projectId === "string" && body.projectId.trim()
      ? body.projectId.trim()
      : "";
  const qs = projectId
    ? `?project_id=${encodeURIComponent(projectId)}&workspace_id=${encodeURIComponent(auth.actor.workspaceId)}`
    : `?workspace_id=${encodeURIComponent(auth.actor.workspaceId)}`;

  const res = await callCoolTrafficApi(`/run/capi-sync${qs}`, {
    method: "POST",
    timeoutMs: 60_000,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
