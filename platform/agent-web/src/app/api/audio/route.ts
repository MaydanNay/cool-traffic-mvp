import { NextResponse } from "next/server";
import {
  checkAudioAnalysisRateLimit,
  createAudioAnalysisForActor,
  listAudioAnalyses,
  MAX_AUDIO_ANALYSIS_BYTES,
  MAX_AUDIO_JSON_BYTES,
  normalizeAudioAnalysisMode,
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

function asOptionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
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

  const records = await listAudioAnalyses(auth.actor.workspaceId);
  return jsonResponse({ workspaceId: auth.actor.workspaceId, records });
}

export async function POST(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, csrf.status);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let workspaceIdRaw: string | null = null;
  let title: string | null = null;
  let modeRaw: string | null = null;
  let customPrompt: string | null = null;
  let transcriptText: string | null = null;
  let audioFile: File | null = null;

  if (contentType.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return jsonResponse({ error: "Некорректные данные формы" }, 400);
    }
    workspaceIdRaw = asOptionalString(form.get("workspaceId"));
    title = asOptionalString(form.get("title"));
    modeRaw = asOptionalString(form.get("mode"));
    customPrompt = asOptionalString(form.get("customPrompt"));
    transcriptText = asOptionalString(form.get("transcriptText"));
    const maybeAudio = form.get("audio");
    if (maybeAudio instanceof File && maybeAudio.size > 0) {
      audioFile = maybeAudio;
    }
  } else {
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
    workspaceIdRaw = asOptionalString(rec.workspaceId);
    title = asOptionalString(rec.title);
    modeRaw = asOptionalString(rec.mode);
    customPrompt = asOptionalString(rec.customPrompt);
    transcriptText = asOptionalString(rec.transcriptText);
  }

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

  const mode = normalizeAudioAnalysisMode(modeRaw || "summary");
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

  let audioBuffer: Buffer | null = null;
  let filename: string | null = null;
  if (audioFile) {
    if (audioFile.size > MAX_AUDIO_ANALYSIS_BYTES) {
      return jsonResponse({ error: "Файл слишком большой. Максимальный размер — 10 МБ" }, 413);
    }
    audioBuffer = Buffer.from(await audioFile.arrayBuffer());
    filename = audioFile.name;
  }

  const res = await createAudioAnalysisForActor(auth.actor, {
    title,
    mode,
    customPrompt,
    audioBuffer,
    filename,
    transcriptText,
  });
  if (!res.ok) {
    return jsonResponse({ error: res.error }, res.status);
  }

  return jsonResponse({ ok: true, record: res.record }, 201);
}
