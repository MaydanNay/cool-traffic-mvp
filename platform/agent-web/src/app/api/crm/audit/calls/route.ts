import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  checkCallAuditRateLimit,
  createCallAuditForActor,
  listCallAuditsForActor,
  MAX_CALL_AUDIO_BYTES,
  verifyCookieRequestOrigin,
} from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const MAX_CALL_JSON_BYTES = 64 * 1024; // 64 КБ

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
    "sales_ai_audit",
    { fallback: false }
  );
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль ИИ-аудита (sales_ai_audit) отключён для этого workspace" },
      403
    );
  }

  const res = await listCallAuditsForActor(auth.actor, {
    managerId: url.searchParams.get("managerId"),
  });
  if (!res.ok) {
    return jsonResponse({ error: res.error }, res.status);
  }

  return jsonResponse({
    workspaceId: auth.actor.workspaceId,
    calls: res.calls,
    summary: res.summary,
  });
}

export async function POST(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, csrf.status);
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();

  let workspaceIdRaw: string | null = null;
  let managerId: string | null = null;
  let managerName: string | null = null;
  let clientLabel: string | null = null;
  let dealId: string | null = null;
  let checklistPreset: string | null = null;
  let estimatedDealKzt: unknown = null;
  let durationSec: unknown = null;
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
    managerId = asOptionalString(form.get("managerId"));
    managerName = asOptionalString(form.get("managerName"));
    clientLabel = asOptionalString(form.get("clientLabel"));
    dealId = asOptionalString(form.get("dealId"));
    checklistPreset = asOptionalString(form.get("checklistPreset"));
    estimatedDealKzt = form.get("estimatedDealKzt");
    durationSec = form.get("durationSec");
    transcriptText = asOptionalString(form.get("transcriptText"));
    const maybeAudio = form.get("audio");
    if (maybeAudio instanceof File && maybeAudio.size > 0) {
      audioFile = maybeAudio;
    }
  } else {
    let body: unknown;
    try {
      const rawText = await request.text();
      if (Buffer.byteLength(rawText, "utf8") > MAX_CALL_JSON_BYTES) {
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
    managerId = asOptionalString(rec.managerId);
    managerName = asOptionalString(rec.managerName);
    clientLabel = asOptionalString(rec.clientLabel);
    dealId = asOptionalString(rec.dealId);
    checklistPreset = asOptionalString(rec.checklistPreset);
    estimatedDealKzt = rec.estimatedDealKzt;
    durationSec = rec.durationSec;
    transcriptText = asOptionalString(rec.transcriptText);
  }

  const auth = await authorizeCrmFromRequest(request, workspaceIdRaw);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  if (auth.actor.role !== "admin") {
    return jsonResponse(
      { error: "Загружать и разбирать звонки может только admin тенанта" },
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

  const rlKey = `${auth.actor.workspaceId}:${auth.actor.userId}`;
  const rl = checkCallAuditRateLimit(rlKey);
  if (!rl.allowed) {
    return jsonResponse(
      { error: "Слишком много запросов на разбор звонков. Повторите позже." },
      429,
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  let audioPayload: { buffer: Buffer; filename: string } | null = null;
  if (audioFile) {
    if (audioFile.size > MAX_CALL_AUDIO_BYTES) {
      return jsonResponse(
        { error: "Файл слишком большой. Максимальный размер — 10 МБ" },
        413
      );
    }
    const ab = await audioFile.arrayBuffer();
    audioPayload = {
      buffer: Buffer.from(ab),
      filename: audioFile.name || "call-audio.mp3",
    };
  }

  try {
    const res = await createCallAuditForActor({
      actor: auth.actor,
      audio: audioPayload,
      transcriptText,
      managerId,
      managerName,
      clientLabel,
      dealId,
      checklistPreset,
      estimatedDealKzt,
      durationSec,
    });
    if (!res.ok) {
      return jsonResponse({ error: res.error }, res.status);
    }
    return jsonResponse({ ok: true, call: res.call }, 201);
  } catch (error) {
    console.error("[api/crm/audit/calls POST] ошибка разбора звонка", {
      workspaceId: auth.actor.workspaceId,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось выполнить разбор звонка" }, 500);
  }
}
