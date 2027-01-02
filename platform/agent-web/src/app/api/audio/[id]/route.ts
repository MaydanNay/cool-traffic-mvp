import { NextResponse } from "next/server";
import { deleteAudioAnalysisForActor } from "@/lib/audio-analysis-service";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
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

  if (auth.actor.role === "viewer") {
    return jsonResponse({ error: "Роль наблюдателя не может удалять записи" }, 403);
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "ai_audio_analysis",
    { fallback: false }
  );
  if (!enabled) {
    return jsonResponse(
      { error: "Продукт «AI-анализ аудио и встреч» отключён для этого пространства" },
      403
    );
  }

  const { id } = await context.params;
  const res = await deleteAudioAnalysisForActor(auth.actor, id);
  if (!res.ok) {
    return jsonResponse({ error: res.error }, res.status);
  }

  return jsonResponse({ ok: true });
}
