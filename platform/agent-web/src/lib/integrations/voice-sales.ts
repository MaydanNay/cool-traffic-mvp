import crypto from "node:crypto";
import type { PipelineStage } from "@prisma/client";
import { buildQualifiedConversion } from "@/lib/crm-service";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_WORKSPACE_ID,
  getWorkspaceModuleConfig,
} from "@/lib/workspace-modules";

export type VoiceSalesConfig = {
  baseUrl: string;
  apiKey: string;
  webhookSecret: string;
  defaultTemplateId?: string;
  defaultVoice?: string;
  defaultCompany?: string;
  defaultProduct?: string;
  defaultBenefit?: string;
  autoMoveLost: boolean;
  configured: boolean;
};

export type VoiceSalesTemplate = {
  id: string;
  name: string;
  voice?: string | null;
};

export type VoiceSalesCallMode = "immediate" | "queue";

export type VoiceSalesContextInput =
  | string
  | {
      company?: string;
      reason?: string;
      product?: string;
      benefit?: string;
      audience?: string;
      price?: string;
      objections?: string[];
      next_step?: string;
      notes?: string;
    };

export type TriggerVoiceCallResult =
  | {
      ok: true;
      mode: VoiceSalesCallMode;
      callId?: string;
      queueId?: string;
      status: string;
      raw: Record<string, unknown>;
    }
  | { ok: false; status: number; error: string };

const E164_RE = /^\+[1-9]\d{7,14}$/;
const API_KEY_REF_RE = /^VOICE_SALES_[A-Z0-9_]*KEY[A-Z0-9_]*$/;
const WEBHOOK_SECRET_REF_RE = /^VOICE_SALES_[A-Z0-9_]*SECRET[A-Z0-9_]*$/;

const PRIVATE_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|0\.0\.0\.0|\[::1\]|.*\.local|.*\.internal)$/i;

const QUALIFICATION_LABELS: Record<string, string> = {
  hot: "Горячий (hot)",
  warm: "Тёплый (warm)",
  cold: "Холодный (cold)",
  not_interested: "Не интересно",
  wrong_number: "Неверный номер",
  do_not_call: "Не звонить (DNC)",
};

const CALL_STATUS_LABELS: Record<string, string> = {
  queued: "В очереди",
  dialing: "Набор номера",
  in_progress: "Разговор",
  completed: "Завершён",
  voicemail: "Автоответчик",
  no_answer: "Не ответил",
  busy: "Занято",
  failed: "Ошибка",
  no_response: "Нет ответа",
};

const webhookHits = new Map<string, { count: number; resetAt: number }>();

/** Ограничивает частоту входящих вебхуков от mimora_voice (120 запросов / мин на workspace). */
export function checkVoiceWebhookRateLimit(
  workspaceId: string,
  limit = 120,
  windowMs = 60_000
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (webhookHits.size > 500) {
    for (const [key, entry] of webhookHits) {
      if (now >= entry.resetAt) webhookHits.delete(key);
    }
  }
  const cur = webhookHits.get(workspaceId);
  if (!cur || now >= cur.resetAt) {
    webhookHits.set(workspaceId, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (cur.count >= limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)),
    };
  }
  cur.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function cleanStr(value: unknown, maxLen = 300): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

/** Валидирует внешний HTTPS URL сервиса mimora_voice (защита от SSRF). */
export function validateVoiceBaseUrl(raw: string | undefined): string {
  const value = (raw || "").trim().replace(/\/+$/, "");
  if (!value) return "";
  try {
    const u = new URL(value);
    if (u.protocol !== "https:") return "";
    if (u.username || u.password) return "";
    if (u.hostname.startsWith("[") || u.hostname.includes(":")) return "";
    if (PRIVATE_HOST_RE.test(u.hostname)) return "";
    return `${u.origin}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return "";
  }
}

/** Приводит телефон к строгому формату E.164 (например +77011234567) или возвращает null. */
export function normalizePhoneToE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;

  let candidate = "";
  if (trimmed.startsWith("+")) {
    candidate = `+${digits}`;
  } else if (digits.length === 11 && digits.startsWith("8")) {
    candidate = `+7${digits.slice(1)}`;
  } else if (digits.length === 10) {
    candidate = `+7${digits}`;
  } else if (digits.length >= 8 && digits.length <= 15) {
    candidate = `+${digits}`;
  } else {
    return null;
  }

  return E164_RE.test(candidate) ? candidate : null;
}

function digitsSuffix10(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  return digits.slice(-10);
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/**
 * Читает конфигурацию подключения к mimora_voice для конкретного workspace.
 * Секреты основного workspace берутся из VOICE_SALES_*, остальных — через apiKeyRef / webhookSecretRef.
 */
export async function getVoiceSalesConfig(
  workspaceId: string
): Promise<VoiceSalesConfig> {
  const cfg = (await getWorkspaceModuleConfig(workspaceId, "ai_voice_sales").catch(
    () => null
  )) as Record<string, unknown> | null;

  let baseUrl = "";
  let apiKey = "";
  let webhookSecret = "";

  const ownUrl = cleanStr(cfg?.baseUrl, 300);
  const ownKeyRef = cleanStr(cfg?.apiKeyRef, 80);
  const ownSecretRef = cleanStr(cfg?.webhookSecretRef, 80);

  if (ownUrl || ownKeyRef || ownSecretRef) {
    baseUrl = validateVoiceBaseUrl(ownUrl);
    if (ownKeyRef && API_KEY_REF_RE.test(ownKeyRef)) {
      apiKey = (process.env[ownKeyRef] || "").trim();
    }
    if (ownSecretRef && WEBHOOK_SECRET_REF_RE.test(ownSecretRef)) {
      webhookSecret = (process.env[ownSecretRef] || "").trim();
    }
  } else if (workspaceId === DEFAULT_WORKSPACE_ID) {
    baseUrl = validateVoiceBaseUrl(process.env.VOICE_SALES_URL);
    apiKey = (process.env.VOICE_SALES_API_KEY || "").trim();
    webhookSecret = (process.env.VOICE_SALES_WEBHOOK_SECRET || "").trim();
  }

  return {
    baseUrl,
    apiKey,
    webhookSecret,
    defaultTemplateId:
      cleanStr(cfg?.defaultTemplateId, 64) ||
      (workspaceId === DEFAULT_WORKSPACE_ID
        ? cleanStr(process.env.VOICE_SALES_DEFAULT_TEMPLATE_ID, 64)
        : undefined),
    defaultVoice:
      cleanStr(cfg?.defaultVoice, 64) ||
      (workspaceId === DEFAULT_WORKSPACE_ID
        ? cleanStr(process.env.VOICE_SALES_DEFAULT_VOICE, 64)
        : undefined),
    defaultCompany:
      cleanStr(cfg?.defaultCompany, 120) ||
      (workspaceId === DEFAULT_WORKSPACE_ID
        ? cleanStr(process.env.VOICE_SALES_DEFAULT_COMPANY, 120)
        : undefined),
    defaultProduct: cleanStr(cfg?.defaultProduct, 200),
    defaultBenefit: cleanStr(cfg?.defaultBenefit, 300),
    autoMoveLost: cfg?.autoMoveLost === true,
    configured: Boolean(baseUrl && apiKey),
  };
}

/** Публичный URL входящего вебхука завершения звонка для настроек mimora_voice. */
export function buildVoiceWebhookUrl(workspaceId: string): string {
  const base = (
    process.env.AGENT_PUBLIC_URL ||
    process.env.CRM_WEBAPP_URL ||
    "https://app.maydi.net"
  )
    .trim()
    .replace(/\/+$/, "");
  return `${base}/api/webhooks/voice/${encodeURIComponent(workspaceId)}`;
}

/**
 * Проверяет подпись входящего вебхука mimora_voice (fail-closed).
 * Поддерживает нативный заголовок X-Signature: sha256=<hex>, а также Bearer / X-Webhook-Secret.
 */
export function verifyVoiceSalesWebhookSignature(
  rawBody: string,
  secret: string,
  request: Request
): boolean {
  const expectedSecret = (secret || "").trim();
  if (!expectedSecret) return false;

  const sigHeader = request.headers.get("x-signature")?.trim();
  if (sigHeader) {
    const providedHex = sigHeader.toLowerCase().startsWith("sha256=")
      ? sigHeader.slice(7).trim().toLowerCase()
      : sigHeader.toLowerCase();
    const expectedHex = crypto
      .createHmac("sha256", expectedSecret)
      .update(rawBody, "utf8")
      .digest("hex");
    if (safeEqual(providedHex, expectedHex)) return true;
    return false;
  }

  const webhookSecretHeader = request.headers.get("x-webhook-secret")?.trim();
  if (webhookSecretHeader && safeEqual(webhookSecretHeader, expectedSecret)) {
    return true;
  }

  const authHeader = request.headers.get("authorization")?.trim() || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer && safeEqual(bearer, expectedSecret)) return true;
  }

  return false;
}

/** Загружает список шаблонов сценариев из mimora_voice (без падения, если сервис недоступен). */
export async function fetchVoiceSalesTemplates(
  config: VoiceSalesConfig
): Promise<VoiceSalesTemplate[]> {
  if (!config.configured) return [];
  try {
    const res = await fetch(`${config.baseUrl}/templates`, {
      method: "GET",
      headers: { Authorization: `Bearer ${config.apiKey}` },
      redirect: "error",
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return [];
    }
    const data = (await res.json().catch(() => [])) as unknown;
    if (!Array.isArray(data)) return [];
    const out: VoiceSalesTemplate[] = [];
    for (const row of data) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const id = cleanStr(r.id, 64);
      const name = cleanStr(r.name, 120);
      if (id && name) {
        out.push({ id, name, voice: cleanStr(r.voice, 64) ?? null });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Запускает исходящий звонок (или постановку в очередь) в mimora_voice.
 */
export async function triggerVoiceSalesCall(params: {
  config: VoiceSalesConfig;
  mode: VoiceSalesCallMode;
  dealId: string;
  phoneNumber: string;
  leadName: string;
  context?: VoiceSalesContextInput;
  templateId?: string;
  scriptPrompt?: string;
  voice?: string;
  idempotencyKey: string;
}): Promise<TriggerVoiceCallResult> {
  if (!params.config.configured) {
    return {
      ok: false,
      status: 503,
      error: "Сервис AI-обзвона не настроен (укажите VOICE_SALES_URL и VOICE_SALES_API_KEY)",
    };
  }

  const e164 = normalizePhoneToE164(params.phoneNumber);
  if (!e164) {
    return {
      ok: false,
      status: 400,
      error: "Некорректный номер телефона (ожидается формат E.164, например +77011234567)",
    };
  }

  const leadName = params.leadName.trim().slice(0, 120) || "Клиент";
  const endpoint = params.mode === "queue" ? "/queue" : "/calls/outbound";

  const body: Record<string, unknown> = {
    phone_number: e164,
    lead_name: leadName,
    external_id: params.dealId,
  };

  if (params.mode === "queue") {
    if (params.templateId) body.template_id = params.templateId;
    if (params.context !== undefined) body.context = params.context;
    if (params.scriptPrompt) body.script_prompt = params.scriptPrompt;
    if (params.voice) body.voice = params.voice;
  } else {
    body.context = params.context;
    if (params.scriptPrompt) body.script_prompt = params.scriptPrompt;
    if (params.voice) body.voice = params.voice;
  }

  try {
    const res = await fetch(`${params.config.baseUrl}${endpoint}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.config.apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": params.idempotencyKey.slice(0, 128),
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(12_000),
    });

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const detail = cleanStr(data.detail, 200) || `HTTP ${res.status}`;
      console.error("[voice-sales] ошибка запуска звонка", {
        status: res.status,
        mode: params.mode,
        dealId: params.dealId,
      });
      // 401 и 403 сервиса означают неверный ключ, а не то, что менеджер вышел из CRM
      const clientError = [400, 404, 409, 422, 429].includes(res.status);
      return { ok: false, status: clientError ? res.status : 502, error: callErrorText(res.status, detail) };
    }

    if (params.mode === "queue") {
      return {
        ok: true,
        mode: "queue",
        queueId: cleanStr(data.id, 64),
        status: cleanStr(data.status, 32) || "pending",
        raw: data,
      };
    }

    return {
      ok: true,
      mode: "immediate",
      callId: cleanStr(data.call_id, 64),
      status: cleanStr(data.status, 32) || "queued",
      raw: data,
    };
  } catch (error) {
    console.error("[voice-sales] сбой сети при вызове mimora_voice", {
      mode: params.mode,
      dealId: params.dealId,
      message: error instanceof Error ? error.message.slice(0, 120) : "network_error",
    });
    return {
      ok: false,
      status: 502,
      error: "Не удалось связаться с сервисом AI-обзвона",
    };
  }
}

function callErrorText(status: number, detail: string): string {
  if (status === 401 || status === 403) return "Сервис AI-обзвона отклонил ключ доступа (VOICE_SALES_API_KEY)";
  if (/do-not-call list/i.test(detail)) return "Клиент просил не звонить";
  if (/outside allowed call hours/i.test(detail)) return "Сейчас нельзя звонить: нерабочее время обзвона";
  if (/already active/i.test(detail)) return "Этому клиенту уже звонят";
  if (/already in the queue/i.test(detail)) return "Этот номер уже в очереди обзвона";
  return detail;
}

/** Метка запуска. Дописывается в самой базе: за время запроса заметки сделки могли измениться. */
export async function appendDealLaunchTag(dealId: string, tag: string): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "Deal"
    SET notes = CASE WHEN btrim(coalesce(notes, '')) = '' THEN ${tag} ELSE rtrim(notes) || E'\\n\\n' || ${tag} END,
        "updatedAt" = now()
    WHERE id = ${dealId}`;
}

function appendNotes(existing: string | null | undefined, addition: string): string {
  const cur = (existing || "").trim();
  if (!cur) return addition;
  return `${cur}\n\n${addition}`;
}

function buildCallSummaryNote(params: {
  callId: string;
  status: string;
  durationSec: number;
  qualStatus?: string;
  summary?: string;
  objections: string[];
  budgetOrNeed?: string;
  callbackIso?: string;
  callbackNote?: string;
  amdCategory?: string;
  recordingUrl?: string;
  nextAttemptAt?: string;
  error?: string;
  transcript: Array<{ speaker?: string; text?: string }>;
}): string {
  const lines: string[] = [
    `[AI-обзвон #${params.callId}]`,
    `Статус: ${CALL_STATUS_LABELS[params.status] || params.status} · ${Math.round(params.durationSec)} сек`,
  ];
  if (params.qualStatus) {
    lines.push(`Квалификация: ${QUALIFICATION_LABELS[params.qualStatus] || params.qualStatus}`);
  }
  if (params.amdCategory) {
    lines.push(`AMD: ${params.amdCategory}`);
  }
  if (params.summary) {
    lines.push(`Резюме: ${params.summary}`);
  }
  if (params.budgetOrNeed) {
    lines.push(`Бюджет/потребность: ${params.budgetOrNeed}`);
  }
  if (params.objections.length) {
    lines.push(`Возражения: ${params.objections.join("; ")}`);
  }
  if (params.callbackIso) {
    lines.push(
      `Перезвон: ${params.callbackIso}${params.callbackNote ? ` (${params.callbackNote})` : ""}`
    );
  }
  if (params.nextAttemptAt) {
    lines.push(`Следующая попытка: ${params.nextAttemptAt}`);
  }
  if (params.recordingUrl) {
    lines.push(`Запись: ${params.recordingUrl}`);
  }
  if (params.error) {
    lines.push(`Ошибка: ${params.error}`);
  }
  const snippet = params.transcript
    .filter((t) => typeof t.text === "string" && t.text.trim())
    .slice(-6)
    .map((t) => {
      const role = t.speaker === "agent" ? "AI" : "Клиент";
      return `${role}: ${String(t.text).trim().slice(0, 180)}`;
    });
  if (snippet.length) {
    lines.push("Фрагмент диалога:", ...snippet);
  }
  return lines.join("\n").slice(0, 3500);
}

/**
 * Обрабатывает входящий вебхук call.finished от mimora_voice:
 * - идемпотентно записывает отчёт в сделку;
 * - переводит hot/warm в qualified (и ставит событие в CrmOutbox для Meta CAPI);
 * - при autoMoveLost переводит отказные звонки в lost;
 * - создаёт задачу перезвона при наличии result.callback.datetime_iso, если сервис не перезвонит сам.
 */
export async function processVoiceSalesWebhook(params: {
  workspaceId: string;
  rawPayload: Record<string, unknown>;
  config: VoiceSalesConfig;
}): Promise<{
  ok: true;
  duplicate?: boolean;
  dealId?: string;
  stageChangedTo?: PipelineStage;
  taskCreated?: boolean;
  reason?: string;
}> {
  const p = params.rawPayload;
  const eventName = cleanStr(p.event, 64);
  if (eventName && eventName !== "call.finished") {
    return { ok: true, reason: "ignored_event" };
  }
  if (cleanStr(p.mode, 32) === "test") {
    return { ok: true, reason: "ignored_test_mode" };
  }
  const callId = cleanStr(p.call_id, 64);
  if (!callId) {
    return { ok: true, reason: "missing_call_id" };
  }

  const externalId = cleanStr(p.external_id, 128);
  const phoneNumber = cleanStr(p.phone_number, 32);
  const status = cleanStr(p.status, 32) || "completed";
  const durationSec =
    typeof p.duration_sec === "number" && Number.isFinite(p.duration_sec) && p.duration_sec >= 0
      ? p.duration_sec
      : 0;
  const errText = cleanStr(p.error, 300);
  const rawRecording = cleanStr(p.recording_url, 500);
  const recordingUrl = rawRecording && /^(https?:\/\/|\/)/.test(rawRecording) ? rawRecording : undefined;
  const nextAttemptAt = cleanStr(p.next_attempt_at, 64);

  const result =
    p.result && typeof p.result === "object" && !Array.isArray(p.result)
      ? (p.result as Record<string, unknown>)
      : {};
  const qualification =
    result.qualification &&
    typeof result.qualification === "object" &&
    !Array.isArray(result.qualification)
      ? (result.qualification as Record<string, unknown>)
      : null;
  const callback =
    result.callback && typeof result.callback === "object" && !Array.isArray(result.callback)
      ? (result.callback as Record<string, unknown>)
      : null;

  const qualStatus = qualification ? cleanStr(qualification.status, 32) : undefined;
  const summary = qualification ? cleanStr(qualification.summary, 600) : undefined;
  const budgetOrNeed = qualification ? cleanStr(qualification.budget_or_need, 300) : undefined;
  const objections = Array.isArray(qualification?.objections)
    ? qualification!.objections
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 120))
        .slice(0, 6)
    : [];
  const callbackIso = callback ? cleanStr(callback.datetime_iso, 64) : undefined;
  const callbackNote = callback ? cleanStr(callback.note, 240) : undefined;
  const amdCategory = cleanStr(result.amd_category, 64);
  const transcript = Array.isArray(p.transcript)
    ? (p.transcript as Array<{ speaker?: string; text?: string }>)
    : [];

  // Ищем сделку внутри workspaceId: сначала по external_id, иначе по последним 10 цифрам телефона.
  let deal = externalId
    ? await prisma.deal.findFirst({
        where: { id: externalId, workspaceId: params.workspaceId },
        include: { lead: true },
      })
    : null;

  if (!deal && phoneNumber) {
    const suffix = digitsSuffix10(phoneNumber);
    if (suffix) {
      // Телефон в заявке бывает с пробелами и дефисами, поэтому сравниваем только цифры
      const [match] = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT d.id FROM "Deal" d JOIN "Lead" l ON l.id = d."leadId"
        WHERE d."workspaceId" = ${params.workspaceId}
          AND d.stage IN ('new', 'in_progress', 'qualified')
          AND right(regexp_replace(coalesce(l.phone, ''), '\\D', '', 'g'), 10) = ${suffix}
        ORDER BY d."updatedAt" DESC LIMIT 1`;
      deal = match
        ? await prisma.deal.findUnique({ where: { id: match.id }, include: { lead: true } })
        : null;
    }
  }

  if (!deal) {
    return { ok: true, reason: "deal_not_found" };
  }

  const noteBlock = buildCallSummaryNote({
    callId,
    status,
    durationSec,
    qualStatus,
    summary,
    objections,
    budgetOrNeed,
    callbackIso,
    callbackNote,
    amdCategory,
    recordingUrl,
    nextAttemptAt,
    error: errText,
    transcript,
  });

  const isHot = qualStatus === "hot" || qualStatus === "warm";
  const isRefusal =
    params.config.autoMoveLost &&
    (qualStatus === "not_interested" || qualStatus === "wrong_number" || qualStatus === "do_not_call");
  const conversion = isHot
    ? await buildQualifiedConversion({
        workspaceId: params.workspaceId,
        deal,
        lead: deal.lead,
        phone: phoneNumber,
      })
    : null;
  // О перезвоне, который сервис уже запланировал сам, менеджеру задачу не ставим: клиенту позвонили бы дважды
  const due = callbackIso && p.next_attempt_kind !== "callback" ? new Date(callbackIso) : null;
  const taskDue = due && !Number.isNaN(due.getTime()) ? due : null;
  const { id: dealId } = deal;

  // Одной транзакцией: при сбое сервис повторит вебхук, и отчёт, стадия, задача и события запишутся целиком.
  // Блокировка строки не даёт одновременным звонкам затереть отчёты друг друга.
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Deal" WHERE id = ${dealId} FOR UPDATE`;
    const current = await tx.deal.findUnique({ where: { id: dealId }, include: { lead: true } });
    if (!current) return { ok: true as const, reason: "deal_not_found" };
    if ((current.notes || "").includes(`[AI-обзвон #${callId}]`)) {
      return { ok: true as const, duplicate: true, dealId };
    }

    let nextStage: PipelineStage | undefined;
    if (isHot && (current.stage === "new" || current.stage === "in_progress")) {
      nextStage = "qualified";
    } else if (isRefusal && current.stage !== "won" && current.stage !== "lost") {
      nextStage = "lost";
    }

    const updated = await tx.deal.update({
      where: { id: dealId },
      data: {
        notes: appendNotes(current.notes, noteBlock),
        ...(nextStage ? { stage: nextStage } : {}),
      },
    });

    if (nextStage) {
      await tx.dealStageHistory.create({
        data: {
          workspaceId: params.workspaceId,
          dealId,
          fromStage: current.stage,
          toStage: nextStage,
          changedBy: "ai-voice-sales",
          note: summary || `AI-обзвон #${callId} (${qualStatus})`,
        },
      });
      if (nextStage === "qualified" && (current.lead?.status === "NEW" || current.lead?.status === "CONTACTED")) {
        await tx.lead.update({ where: { id: current.leadId }, data: { status: "QUALIFIED" } });
      }
      const events = [
        {
          workspaceId: params.workspaceId,
          target: "webhook",
          eventType: "deal.stage_changed",
          idempotencyKey: `deal-stage:${dealId}:${current.stage}:${nextStage}:${updated.updatedAt.getTime()}`,
          payload: {
            dealId,
            fromStage: current.stage,
            toStage: nextStage,
            changedBy: "ai-voice-sales",
            amount: updated.amount,
            currency: updated.currency,
            adId: updated.adId,
            ctwaClid: updated.ctwaClid,
          },
        },
        ...(nextStage === "qualified" && conversion ? [conversion] : []),
      ];
      await tx.crmOutbox.createMany({ data: events, skipDuplicates: true });
    }

    if (taskDue) {
      await tx.crmTask.create({
        data: {
          workspaceId: params.workspaceId,
          dealId,
          leadId: current.leadId,
          title: `Перезвонить клиенту (AI-обзвон)${callbackNote ? `: ${callbackNote.slice(0, 100)}` : ""}`,
          dueAt: taskDue,
          assignedToId: current.assignedToId,
        },
      });
    }

    return { ok: true as const, dealId, stageChangedTo: nextStage, taskCreated: Boolean(taskDue) };
  });
}
