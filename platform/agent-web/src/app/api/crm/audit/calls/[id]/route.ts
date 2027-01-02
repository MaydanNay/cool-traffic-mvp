import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  deleteCallAuditForActor,
  getCallAuditDetailForActor,
  verifyCookieRequestOrigin,
} from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "sales_ai_audit",
    { fallback: false }
  );
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль ИИ-аудита (sales_ai_audit) отключён для этого workspace" },
      403
    );
  }

  const { id } = await context.params;
  const res = await getCallAuditDetailForActor(auth.actor, id);
  if (!res.ok) {
    return jsonResponse({ error: res.error }, res.status);
  }
  return jsonResponse({ call: res.call });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, csrf.status);
  }

  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  if (auth.actor.role !== "admin") {
    return jsonResponse(
      { error: "Удалять разборы звонков может только admin тенанта" },
      403
    );
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "sales_ai_audit",
    { fallback: false }
  );
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль ИИ-аудита (sales_ai_audit) отключён для этого workspace" },
      403
    );
  }

  const { id } = await context.params;
  const res = await deleteCallAuditForActor(auth.actor, id);
  if (!res.ok) {
    return jsonResponse({ error: res.error }, res.status);
  }
  return jsonResponse({ ok: true });
}
