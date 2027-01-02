import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  deleteReputationRequestForActor,
  resolveReputationRequestForActor,
} from "@/lib/reputation-service";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status);

  const rawText = await request.text().catch(() => "");
  if (Buffer.byteLength(rawText, "utf8") > 8 * 1024) {
    return jsonResponse({ error: "Слишком большой размер JSON-запроса" }, 413);
  }

  let body: Record<string, unknown> = {};
  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return jsonResponse({ error: "Некорректный JSON" }, 400);
    }
  }

  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    typeof body.workspaceId === "string" ? body.workspaceId : url.searchParams.get("workspaceId")
  );
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      403
    );
  }

  const { id } = await context.params;
  const res = await resolveReputationRequestForActor({
    actor: auth.actor,
    id,
    resolutionNote: typeof body.resolutionNote === "string" ? body.resolutionNote : null,
  });
  if (!res.ok) return jsonResponse({ error: res.error }, res.status);
  return jsonResponse({ ok: true, request: res.request });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status);

  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      403
    );
  }

  const { id } = await context.params;
  const res = await deleteReputationRequestForActor(auth.actor, id);
  if (!res.ok) return jsonResponse({ error: res.error }, res.status);
  return jsonResponse({ ok: true });
}
