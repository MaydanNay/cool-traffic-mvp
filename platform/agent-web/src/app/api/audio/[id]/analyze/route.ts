import { NextResponse } from "next/server";
import {
  checkAudioAnalysisRateLimit,
  MAX_AUDIO_JSON_BYTES,
  normalizeAudioAnalysisMode,
  runAdditionalAudioAnalysisForActor,
} from "@/lib/audio-analysis-service";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { ...SECURITY_HEADERS, ...extraHeaders },
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, csrf.status);
  }

  let body: unknown;
  try {
    const rawText = await request.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_AUDIO_JSON_BYTES) {
      return jsonResponse({ error: "Слишком большой размер JSON-запроса" }, 413);
    }
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }

  const rec = body as Record<string, unknown>;
  const workspaceIdRaw = typeof rec.workspaceId === "string" ? rec.workspaceId.trim() : null;
  const auth = await authorizeCrmFromRequest(request, workspaceIdRaw);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  if (auth.actor.role === "viewer") {
    return jsonResponse({ error: "Роль наблюдателя не может запускать разбор аудио" }, 403);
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

  const mode = normalizeAudioAnalysisMode(rec.mode);
  if (!mode) {
    return jsonResponse({ error: "Некорректный режим анализа" }, 400);
  }

  const rlKey = `${auth.actor.workspaceId}:${auth.actor.userId}`;
  const rl = checkAudioAnalysisRateLimit(rlKey);
  if (!rl.allowed) {
    return jsonResponse(
      { error: "Слишком много запросов. Попробуйте позже." },
      429,
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  const { id } = await context.params;
  const customPrompt = typeof rec.customPrompt === "string" ? rec.customPrompt : null;
  const res = await runAdditionalAudioAnalysisForActor(auth.actor, id, {
    mode,
    customPrompt,
  });
  if (!res.ok) {
    return jsonResponse({ error: res.error }, res.status);
  }

  return jsonResponse({ ok: true, record: res.record });
}
