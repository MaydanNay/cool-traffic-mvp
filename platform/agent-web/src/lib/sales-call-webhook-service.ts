import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import type { CrmActor } from "@/lib/crm-auth";
import { prisma } from "@/lib/prisma";
import {
  defaultEvaluateCallTranscript,
  defaultTranscribeCallAudio,
  detectAudioMagicBytes,
  maskCallPiiForLlm,
  MAX_CALL_AUDIO_BYTES,
  MAX_TRANSCRIPT_CHARS,
  MIN_TRANSCRIPT_CHARS,
  normalizeChecklistPreset,
  type CallChecklistPresetId,
  type CallEvaluatorFn,
  type CallTranscriberFn,
} from "@/lib/sales-call-audit-service";
import { normalizeWorkspaceId, setWorkspaceModuleEnabled } from "@/lib/workspace-modules";

// TODO(security): аудиозаписи по recordingUrl скачиваются только в память (Buffer)
// и не сохраняются на диск. После обработки ссылка recordingUrl затирается (null).
// При добавлении постоянного файлового хранилища потребуется антивирусная проверка
// и хранение вне web root.

const WEBHOOK_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 минут
const WEBHOOK_RATE_LIMIT_MAX_REQUESTS = 60;
const WEBHOOK_RATE_LIMIT_MAX_KEYS = 5_000;
const MAX_RECORDING_REDIRECTS = 3;
const MAX_RECORDING_DOWNLOAD_MS = 30_000;
const MAX_QUEUE_ATTEMPTS = 3;
const STUCK_PROCESSING_MS = 10 * 60 * 1000; // 10 минут
const MAX_ALLOWED_HOSTS = 20;

const SAFE_SOURCE_RE = /^[a-z0-9_-]{2,32}$/;
const TELEGRAM_CHAT_ID_RE = /^-?\d{5,20}$/;
const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const DIGEST_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DIGEST_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const CALL_DIGEST_TIMEZONES = [
  { id: "Asia/Almaty", label: "Алматы / Астана (UTC+5)" },
  { id: "Asia/Aqtobe", label: "Актобе / Атырау (UTC+5)" },
  { id: "Asia/Tashkent", label: "Ташкент (UTC+5)" },
  { id: "Asia/Bishkek", label: "Бишкек (UTC+6)" },
  { id: "Europe/Moscow", label: "Москва (UTC+3)" },
  { id: "UTC", label: "UTC" },
] as const;

const ALLOWED_DIGEST_TIMEZONES = new Set<string>(CALL_DIGEST_TIMEZONES.map((t) => t.id));

export type CallWebhookProviderHint = "auto" | "generic" | "bitrix24" | "amocrm";

export type CallWebhookStoredConfig = {
  enabled: boolean;
  secretSha256: string | null;
  secretLast4: string | null;
  defaultPreset: CallChecklistPresetId;
  defaultDealKzt: number | null;
  allowedRecordingHosts: string[];
  telegramAlertsEnabled: boolean;
  telegramChatId: string | null;
  alertScoreThreshold: number;
  dailyDigestEnabled: boolean;
  dailyDigestTime: string;
  dailyDigestTimezone: string;
  lastDailyDigestDate: string | null;
};

export type CallWebhookPublicConfig = Omit<CallWebhookStoredConfig, "secretSha256"> & {
  secretConfigured: boolean;
};

export type NormalizedIncomingCall = {
  source: string;
  externalCallId: string | null;
  recordingUrl: string | null;
  transcriptText: string | null;
  managerId: string | null;
  managerEmail: string | null;
  managerName: string | null;
  managerExternalId: string | null;
  clientLabel: string | null;
  dealId: string | null;
  durationSec: number | null;
  estimatedDealKzt: number | null;
  checklistPreset: CallChecklistPresetId | null;
};

export type DnsLookupFn = (
  hostname: string,
  options: { all: true }
) => Promise<Array<{ address: string; family: number }>>;

const CANONICAL_MIME_MAP: Record<"mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac", string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
};

function defaultConfig(): CallWebhookStoredConfig {
  return {
    enabled: false,
    secretSha256: null,
    secretLast4: null,
    defaultPreset: "standard",
    defaultDealKzt: null,
    allowedRecordingHosts: [],
    telegramAlertsEnabled: false,
    telegramChatId: null,
    alertScoreThreshold: 50,
    dailyDigestEnabled: false,
    dailyDigestTime: "20:00",
    dailyDigestTimezone: "Asia/Almaty",
    lastDailyDigestDate: null,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function cleanString(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const t = value.trim();
  if (!t) return null;
  return t.slice(0, maxLen);
}

function cleanPositiveInt(value: unknown, max: number): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(max, Math.round(num));
}

function normalizeAllowedHost(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let host = raw.trim().toLowerCase();
  if (!host) return null;
  if (host.includes("://")) {
    try {
      host = new URL(host).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  host = host.split("/")[0]?.split(":")[0]?.replace(/^\*\./, "").trim() || "";
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }
  if (!HOSTNAME_RE.test(host)) return null;
  return host;
}

export function normalizeAllowedHostsList(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[\s,;]+/)
      : [];
  const seen = new Set<string>();
  for (const item of arr) {
    const h = normalizeAllowedHost(item);
    if (h) seen.add(h);
    if (seen.size >= MAX_ALLOWED_HOSTS) break;
  }
  return Array.from(seen);
}

function normalizeStoredConfig(raw: unknown): CallWebhookStoredConfig {
  const r = asRecord(raw);
  const base = defaultConfig();
  const secretSha256 =
    typeof r.secretSha256 === "string" && /^[a-f0-9]{64}$/i.test(r.secretSha256.trim())
      ? r.secretSha256.trim().toLowerCase()
      : null;
  const secretLast4 =
    typeof r.secretLast4 === "string" && r.secretLast4.trim().length > 0
      ? r.secretLast4.trim().slice(-4)
      : null;
  const chatId =
    typeof r.telegramChatId === "string" && TELEGRAM_CHAT_ID_RE.test(r.telegramChatId.trim())
      ? r.telegramChatId.trim()
      : null;
  const thresholdRaw = Number(r.alertScoreThreshold);
  const alertScoreThreshold = Number.isFinite(thresholdRaw)
    ? Math.max(0, Math.min(100, Math.round(thresholdRaw)))
    : base.alertScoreThreshold;
  const rawDigestTime = typeof r.dailyDigestTime === "string" ? r.dailyDigestTime.trim() : "";
  const dailyDigestTime = DIGEST_TIME_RE.test(rawDigestTime) ? rawDigestTime : base.dailyDigestTime;
  const rawDigestTz = typeof r.dailyDigestTimezone === "string" ? r.dailyDigestTimezone.trim() : "";
  const dailyDigestTimezone = ALLOWED_DIGEST_TIMEZONES.has(rawDigestTz)
    ? rawDigestTz
    : base.dailyDigestTimezone;
  const rawLastDate = typeof r.lastDailyDigestDate === "string" ? r.lastDailyDigestDate.trim() : "";
  const lastDailyDigestDate = DIGEST_DATE_RE.test(rawLastDate) ? rawLastDate : null;

  return {
    enabled: Boolean(r.enabled),
    secretSha256,
    secretLast4,
    defaultPreset: normalizeChecklistPreset(r.defaultPreset),
    defaultDealKzt: cleanPositiveInt(r.defaultDealKzt, 500_000_000),
    allowedRecordingHosts: normalizeAllowedHostsList(r.allowedRecordingHosts),
    telegramAlertsEnabled: Boolean(r.telegramAlertsEnabled),
    telegramChatId: chatId,
    alertScoreThreshold,
    dailyDigestEnabled: Boolean(r.dailyDigestEnabled),
    dailyDigestTime,
    dailyDigestTimezone,
    lastDailyDigestDate,
  };
}

export function toPublicCallWebhookConfig(
  cfg: CallWebhookStoredConfig
): CallWebhookPublicConfig {
  return {
    enabled: cfg.enabled,
    secretConfigured: Boolean(cfg.secretSha256),
    secretLast4: cfg.secretLast4,
    defaultPreset: cfg.defaultPreset,
    defaultDealKzt: cfg.defaultDealKzt,
    allowedRecordingHosts: cfg.allowedRecordingHosts,
    telegramAlertsEnabled: cfg.telegramAlertsEnabled,
    telegramChatId: cfg.telegramChatId,
    alertScoreThreshold: cfg.alertScoreThreshold,
    dailyDigestEnabled: cfg.dailyDigestEnabled,
    dailyDigestTime: cfg.dailyDigestTime,
    dailyDigestTimezone: cfg.dailyDigestTimezone,
    lastDailyDigestDate: cfg.lastDailyDigestDate,
  };
}

export function hashCallWebhookSecret(plain: string): string {
  return crypto.createHash("sha256").update(plain, "utf8").digest("hex");
}

export function verifyCallWebhookSecret(
  storedHash: string | null,
  provided: string
): boolean {
  if (!storedHash || !/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  const clean = provided.trim();
  if (!clean) return false;
  const providedHash = hashCallWebhookSecret(clean);
  const a = Buffer.from(storedHash.toLowerCase(), "hex");
  const b = Buffer.from(providedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Читает актуальный конфиг callWebhook напрямую из БД (без устаревшего кеша). */
export async function getCallWebhookConfig(
  workspaceIdRaw: string
): Promise<CallWebhookStoredConfig> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const row = await prisma.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: { workspaceId, moduleKey: "sales_ai_audit" },
    },
    select: { config: true },
  });
  const cfg = asRecord(row?.config);
  return normalizeStoredConfig(cfg.callWebhook);
}

export async function updateCallWebhookConfig(params: {
  workspaceId: string;
  actorEmail: string;
  patch: Partial<{
    enabled: boolean;
    defaultPreset: string;
    defaultDealKzt: unknown;
    allowedRecordingHosts: unknown;
    telegramAlertsEnabled: boolean;
    telegramChatId: string | null;
    alertScoreThreshold: number;
    dailyDigestEnabled: boolean;
    dailyDigestTime: string;
    dailyDigestTimezone: string;
  }>;
  rotateSecret?: boolean;
}): Promise<{
  config: CallWebhookPublicConfig;
  generatedSecret?: string;
}> {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const existingRow = await prisma.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: { workspaceId, moduleKey: "sales_ai_audit" },
    },
    select: { enabled: true, config: true },
  });

  const existingRootConfig = asRecord(existingRow?.config);
  const current = normalizeStoredConfig(existingRootConfig.callWebhook);
  const next: CallWebhookStoredConfig = { ...current };

  if (typeof params.patch.enabled === "boolean") {
    next.enabled = params.patch.enabled;
  }
  if (params.patch.defaultPreset !== undefined) {
    next.defaultPreset = normalizeChecklistPreset(params.patch.defaultPreset);
  }
  if (params.patch.defaultDealKzt !== undefined) {
    next.defaultDealKzt = cleanPositiveInt(params.patch.defaultDealKzt, 500_000_000);
  }
  if (params.patch.allowedRecordingHosts !== undefined) {
    next.allowedRecordingHosts = normalizeAllowedHostsList(params.patch.allowedRecordingHosts);
  }
  if (typeof params.patch.telegramAlertsEnabled === "boolean") {
    next.telegramAlertsEnabled = params.patch.telegramAlertsEnabled;
  }
  if (params.patch.telegramChatId !== undefined) {
    const rawChat = (params.patch.telegramChatId || "").trim();
    next.telegramChatId = TELEGRAM_CHAT_ID_RE.test(rawChat) ? rawChat : null;
  }
  if (params.patch.alertScoreThreshold !== undefined) {
    const num = Number(params.patch.alertScoreThreshold);
    if (Number.isFinite(num)) {
      next.alertScoreThreshold = Math.max(0, Math.min(100, Math.round(num)));
    }
  }
  if (typeof params.patch.dailyDigestEnabled === "boolean") {
    next.dailyDigestEnabled = params.patch.dailyDigestEnabled;
  }
  if (typeof params.patch.dailyDigestTime === "string") {
    const t = params.patch.dailyDigestTime.trim();
    if (DIGEST_TIME_RE.test(t)) {
      next.dailyDigestTime = t;
    }
  }
  if (typeof params.patch.dailyDigestTimezone === "string") {
    const tz = params.patch.dailyDigestTimezone.trim();
    if (ALLOWED_DIGEST_TIMEZONES.has(tz)) {
      next.dailyDigestTimezone = tz;
    }
  }

  let generatedSecret: string | undefined;
  if (params.rotateSecret) {
    generatedSecret = crypto.randomBytes(24).toString("hex");
    next.secretSha256 = hashCallWebhookSecret(generatedSecret);
    next.secretLast4 = generatedSecret.slice(-4);
  }

  const mergedRootConfig = {
    ...existingRootConfig,
    callWebhook: next,
  };

  await setWorkspaceModuleEnabled({
    workspaceId,
    moduleKey: "sales_ai_audit",
    enabled: existingRow ? existingRow.enabled : true,
    config: mergedRootConfig,
    actor: params.actorEmail,
  });

  return {
    config: toPublicCallWebhookConfig(next),
    ...(generatedSecret ? { generatedSecret } : {}),
  };
}

// Скользящее окно rate-limit на входящие вебхуки по workspaceId
const webhookRateBuckets = new Map<string, number[]>();

function pruneWebhookRateBuckets(now: number) {
  const cutoff = now - WEBHOOK_RATE_LIMIT_WINDOW_MS;
  for (const [key, tsList] of webhookRateBuckets) {
    const alive = tsList.filter((ts) => ts > cutoff);
    if (alive.length === 0) webhookRateBuckets.delete(key);
    else if (alive.length !== tsList.length) webhookRateBuckets.set(key, alive);
  }
  while (webhookRateBuckets.size > WEBHOOK_RATE_LIMIT_MAX_KEYS) {
    const oldest = webhookRateBuckets.keys().next().value;
    if (!oldest) break;
    webhookRateBuckets.delete(oldest);
  }
}

export function checkCallWebhookRateLimit(
  workspaceId: string,
  now = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  pruneWebhookRateBuckets(now);
  const cutoff = now - WEBHOOK_RATE_LIMIT_WINDOW_MS;
  const list = (webhookRateBuckets.get(workspaceId) || []).filter((ts) => ts > cutoff);
  if (list.length >= WEBHOOK_RATE_LIMIT_MAX_REQUESTS) {
    const oldest = list[0] ?? now;
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((oldest + WEBHOOK_RATE_LIMIT_WINDOW_MS - now) / 1000)),
    };
  }
  list.push(now);
  webhookRateBuckets.set(workspaceId, list);
  return { allowed: true, retryAfterSec: 0 };
}

export function clearCallWebhookRateLimit() {
  webhookRateBuckets.clear();
}

function maskPhoneLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4) return null;
  return `Клиент ***${digits.slice(-4)}`;
}

function pickFirstString(
  obj: Record<string, unknown>,
  keys: string[],
  maxLen: number
): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) {
      return v.trim().slice(0, maxLen);
    }
    if (typeof v === "number" && Number.isFinite(v)) {
      return String(v).slice(0, maxLen);
    }
  }
  return null;
}

function pickAmoNoteRecord(payload: Record<string, unknown>): Record<string, unknown> {
  // Плоские form-urlencoded ключи amoCRM: leads[note][0][note][params][link] или contacts[note][0]...
  const flatMap: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    const m = k.match(/^(?:leads|contacts)\[note\]\[\d+\]\[note\](?:\[params\])?\[([a-z0-9_]+)\]$/i);
    if (m) flatMap[m[1].toLowerCase()] = v;
  }
  if (Object.keys(flatMap).length > 0) return flatMap;

  // Вложенный JSON amoCRM: { leads: { note: [{ note: { params: { link, ... } } }] } }
  for (const entityKey of ["leads", "contacts"]) {
    const entity = asRecord(payload[entityKey]);
    const notes = entity.note;
    if (Array.isArray(notes) && notes.length > 0) {
      const noteWrap = asRecord(notes[0]);
      const inner = asRecord(noteWrap.note);
      const params = asRecord(inner.params);
      return { ...inner, ...params };
    }
  }
  return {};
}

function detectProvider(
  payload: Record<string, unknown>,
  hint?: string | null
): Exclude<CallWebhookProviderHint, "auto"> {
  const h = (hint || "").trim().toLowerCase();
  if (h === "bitrix24" || h === "amocrm" || h === "generic") return h;

  const keys = Object.keys(payload);
  if (
    keys.some((k) => k.startsWith("data[CALL_")) ||
    "CALL_ID" in payload ||
    "RECORD_FILE_URL" in payload ||
    "CALL_RECORD_URL" in payload
  ) {
    return "bitrix24";
  }

  if (
    keys.some((k) => /^(?:leads|contacts)\[note\]/i.test(k)) ||
    ("uniq" in payload && "link" in payload) ||
    ("account" in payload && ("leads" in payload || "contacts" in payload))
  ) {
    return "amocrm";
  }

  return "generic";
}

/** Универсальный парсер входящего вебхука (Generic JSON, Bitrix24, amoCRM). */
export function parseIncomingCallWebhookPayload(
  rawPayload: Record<string, unknown>,
  providerHint?: string | null
): { ok: true; data: NormalizedIncomingCall } | { ok: false; status: number; error: string } {
  const provider = detectProvider(rawPayload, providerHint);

  let normalized: NormalizedIncomingCall;

  if (provider === "bitrix24") {
    const nested = asRecord(rawPayload.data);
    const merged: Record<string, unknown> = { ...rawPayload, ...nested };
    const phone = pickFirstString(
      merged,
      ["data[PHONE_NUMBER]", "PHONE_NUMBER", "phone_number"],
      60
    );
    normalized = {
      source: "bitrix24",
      externalCallId: pickFirstString(
        merged,
        ["data[CALL_ID]", "CALL_ID", "call_id", "externalCallId"],
        160
      ),
      recordingUrl: pickFirstString(
        merged,
        [
          "data[RECORD_FILE_URL]",
          "data[CALL_RECORD_URL]",
          "RECORD_FILE_URL",
          "CALL_RECORD_URL",
          "recordingUrl",
        ],
        2000
      ),
      transcriptText: pickFirstString(
        merged,
        ["data[TRANSCRIPT_TEXT]", "transcriptText", "transcript"],
        MAX_TRANSCRIPT_CHARS
      ),
      managerId: null,
      managerEmail: null,
      managerName: pickFirstString(merged, ["data[MANAGER_NAME]", "managerName"], 120),
      managerExternalId: pickFirstString(
        merged,
        ["data[PORTAL_USER_ID]", "PORTAL_USER_ID", "USER_ID"],
        64
      ),
      clientLabel: maskPhoneLabel(phone) || cleanString(merged["data[CLIENT_LABEL]"], 120),
      dealId: pickFirstString(merged, ["data[CRM_ENTITY_ID]", "CRM_ENTITY_ID", "dealId"], 100),
      durationSec: cleanPositiveInt(
        merged["data[CALL_DURATION]"] ?? merged.CALL_DURATION ?? merged.durationSec,
        86_400
      ),
      estimatedDealKzt: cleanPositiveInt(merged.estimatedDealKzt, 500_000_000),
      checklistPreset: merged.checklistPreset
        ? normalizeChecklistPreset(merged.checklistPreset)
        : null,
    };
  } else if (provider === "amocrm") {
    const note = pickAmoNoteRecord(rawPayload);
    const merged: Record<string, unknown> = { ...rawPayload, ...note };
    const phone = pickFirstString(merged, ["phone", "call_from", "call_to"], 60);
    normalized = {
      source: "amocrm",
      externalCallId: pickFirstString(
        merged,
        ["uniq", "call_id", "externalCallId", "id"],
        160
      ),
      recordingUrl: pickFirstString(
        merged,
        ["link", "recording_url", "recordingUrl", "audio_url", "audioUrl"],
        2000
      ),
      transcriptText: pickFirstString(
        merged,
        ["transcriptText", "transcript"],
        MAX_TRANSCRIPT_CHARS
      ),
      managerId: null,
      managerEmail: null,
      managerName: pickFirstString(merged, ["managerName", "responsible_user_name"], 120),
      managerExternalId: pickFirstString(
        merged,
        ["responsible_user_id", "created_by", "user_id"],
        64
      ),
      clientLabel: maskPhoneLabel(phone) || cleanString(merged.clientLabel, 120),
      dealId: pickFirstString(merged, ["element_id", "lead_id", "dealId"], 100),
      durationSec: cleanPositiveInt(merged.duration ?? merged.durationSec, 86_400),
      estimatedDealKzt: cleanPositiveInt(merged.estimatedDealKzt, 500_000_000),
      checklistPreset: merged.checklistPreset
        ? normalizeChecklistPreset(merged.checklistPreset)
        : null,
    };
  } else {
    const rawSource = cleanString(rawPayload.source, 32)?.toLowerCase() || "webhook";
    const source = SAFE_SOURCE_RE.test(rawSource) ? rawSource : "webhook";
    const phone = pickFirstString(rawPayload, ["phone", "clientPhone", "customerPhone"], 60);

    normalized = {
      source,
      externalCallId: pickFirstString(
        rawPayload,
        ["externalCallId", "callId", "call_id", "id"],
        160
      ),
      recordingUrl: pickFirstString(
        rawPayload,
        ["recordingUrl", "audioUrl", "recordUrl", "recording_url", "audio_url", "url"],
        2000
      ),
      transcriptText: pickFirstString(
        rawPayload,
        ["transcriptText", "transcript"],
        MAX_TRANSCRIPT_CHARS
      ),
      managerId: cleanString(rawPayload.managerId, 100),
      managerEmail: cleanString(rawPayload.managerEmail, 160)?.toLowerCase() || null,
      managerName: cleanString(rawPayload.managerName, 120),
      managerExternalId: cleanString(rawPayload.managerExternalId, 64),
      clientLabel:
        cleanString(rawPayload.clientLabel, 160) || maskPhoneLabel(phone),
      dealId: cleanString(rawPayload.dealId, 100),
      durationSec: cleanPositiveInt(rawPayload.durationSec ?? rawPayload.duration, 86_400),
      estimatedDealKzt: cleanPositiveInt(
        rawPayload.estimatedDealKzt ?? rawPayload.dealAmountKzt,
        500_000_000
      ),
      checklistPreset: rawPayload.checklistPreset
        ? normalizeChecklistPreset(rawPayload.checklistPreset)
        : null,
    };
  }

  if (!normalized.recordingUrl && !normalized.transcriptText) {
    return {
      ok: false,
      status: 400,
      error: "Не передан ни recordingUrl (ссылка на запись), ни transcriptText (расшифровка)",
    };
  }
  if (!normalized.recordingUrl && normalized.transcriptText && normalized.transcriptText.length < MIN_TRANSCRIPT_CHARS) {
    return {
      ok: false,
      status: 400,
      error: `Расшифровка слишком короткая (минимум ${MIN_TRANSCRIPT_CHARS} символов)`,
    };
  }

  // Синхронная базовая SSRF-проверка до записи ссылки в БД
  if (normalized.recordingUrl) {
    const syntax = validateRecordingUrlSyntax(normalized.recordingUrl);
    if (!syntax.ok) {
      return { ok: false, status: syntax.status, error: syntax.error };
    }
  }

  return { ok: true, data: normalized };
}

/** Синхронная базовая проверка URL аудиозаписи (без DNS-запроса). */
export function validateRecordingUrlSyntax(
  rawUrl: string
): { ok: true; url: URL; hostname: string } | { ok: false; status: number; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, status: 400, error: "Некорректная ссылка на аудиозапись" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, status: 400, error: "Ссылка на запись должна использовать https://" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 400, error: "Логин/пароль в ссылке на запись запрещены" };
  }
  if (parsed.port && parsed.port !== "443") {
    return { ok: false, status: 400, error: "Разрешён только стандартный HTTPS-порт (443)" };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return { ok: false, status: 400, error: "Локальные адреса для скачивания записей запрещены" };
  }

  if (net.isIP(hostname) !== 0 && isPrivateOrReservedIp(hostname)) {
    return { ok: false, status: 400, error: "Запрещённый IP-адрес записи (SSRF)" };
  }

  return { ok: true, url: parsed, hostname };
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((x) => Number(x));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast + reserved
  return false;
}

/** Возвращает true, если IP является приватным, локальным, link-local, metadata или зарезервированным. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version !== 6) return true;

  if (ip === "::" || ip === "::1" || ip === "0:0:0:0:0:0:0:0" || ip === "0:0:0:0:0:0:0:1") {
    return true;
  }

  // IPv4-mapped IPv6: ::ffff:127.0.0.1 или ::ffff:7f00:1
  const v4MappedDotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4MappedDotted) {
    return isPrivateIpv4(v4MappedDotted[1]);
  }
  const v4MappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    return isPrivateIpv4(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }

  // Unique local fc00::/7 (fc.. / fd..)
  if (/^f[cd][0-9a-f]{0,2}:/i.test(ip)) return true;
  // Link-local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
  // Multicast ff00::/8
  if (/^ff[0-9a-f]{2}:/i.test(ip)) return true;

  return false;
}

/**
 * Жёсткая SSRF-валидация URL аудиозаписи:
 * - только https:// (порт 443), без credentials в URL
 * - запрет localhost / .local / .internal
 * - опциональный allow-list доменов
 * - DNS-резолв всех адресов и блокировка любых приватных/metadata IP
 */
export async function validateSafeRecordingUrl(
  rawUrl: string,
  opts?: {
    allowedHosts?: string[];
    dnsLookup?: DnsLookupFn;
  }
): Promise<{ ok: true; url: URL } | { ok: false; status: number; error: string }> {
  const syntax = validateRecordingUrlSyntax(rawUrl);
  if (!syntax.ok) return syntax;
  const { url: parsed, hostname } = syntax;

  const allowedHosts = opts?.allowedHosts || [];
  if (allowedHosts.length > 0) {
    const allowed = allowedHosts.some((h) => hostname === h || hostname.endsWith(`.${h}`));
    if (!allowed) {
      return {
        ok: false,
        status: 400,
        error: `Домен записи (${hostname}) не входит в белый список`,
      };
    }
  }

  // Если указан прямой публичный IP-адрес — уже проверен в validateRecordingUrlSyntax
  if (net.isIP(hostname) !== 0) {
    return { ok: true, url: parsed };
  }

  const dnsLookup = opts?.dnsLookup ?? ((h, o) => dns.lookup(h, o));
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dnsLookup(hostname, { all: true });
  } catch {
    return { ok: false, status: 502, error: "Не удалось разрешить домен ссылки на запись" };
  }
  if (!records || records.length === 0) {
    return { ok: false, status: 502, error: "Домен записи не вернул IP-адрес" };
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      return { ok: false, status: 400, error: "Ссылка ведёт на внутренний IP-адрес (SSRF)" };
    }
  }

  return { ok: true, url: parsed };
}

/** Безопасное скачивание аудиозаписи в память (SSRF-защита, макс. 3 редиректа, лимит 10 МБ, magic bytes). */
export async function downloadCallRecordingSafe(
  rawUrl: string,
  opts?: {
    allowedHosts?: string[];
    dnsLookup?: DnsLookupFn;
    fetchImpl?: typeof fetch;
  }
): Promise<
  | {
      ok: true;
      buffer: Buffer;
      canonicalExt: "mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac";
      mimeType: string;
      safeDisplayName: string;
    }
  | { ok: false; status: number; error: string }
> {
  const fetchImpl = opts?.fetchImpl ?? fetch;
  let currentUrl = rawUrl;

  for (let step = 0; step <= MAX_RECORDING_REDIRECTS; step += 1) {
    const valid = await validateSafeRecordingUrl(currentUrl, {
      allowedHosts: opts?.allowedHosts,
      dnsLookup: opts?.dnsLookup,
    });
    if (!valid.ok) return valid;

    let res: Response;
    try {
      res = await fetchImpl(valid.url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(MAX_RECORDING_DOWNLOAD_MS),
      });
    } catch {
      return { ok: false, status: 504, error: "Не удалось скачать аудиозапись (таймаут или сбой сети)" };
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location || step === MAX_RECORDING_REDIRECTS) {
        return { ok: false, status: 400, error: "Слишком много редиректов при скачивании записи" };
      }
      try {
        currentUrl = new URL(location, valid.url).toString();
      } catch {
        return { ok: false, status: 400, error: "Некорректный URL редиректа" };
      }
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return {
        ok: false,
        status: res.status >= 500 ? 503 : 400,
        error: `Сервер записи вернул HTTP ${res.status}`,
      };
    }

    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader) {
      const cl = Number(contentLengthHeader);
      if (Number.isFinite(cl) && cl > MAX_CALL_AUDIO_BYTES) {
        await res.body?.cancel().catch(() => {});
        return { ok: false, status: 413, error: "Аудиозапись превышает лимит 10 МБ" };
      }
    }

    const chunks: Buffer[] = [];
    let total = 0;

    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > MAX_CALL_AUDIO_BYTES) {
            await reader.cancel().catch(() => {});
            return { ok: false, status: 413, error: "Аудиозапись превышает лимит 10 МБ" };
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > MAX_CALL_AUDIO_BYTES) {
        return { ok: false, status: 413, error: "Аудиозапись превышает лимит 10 МБ" };
      }
      chunks.push(Buffer.from(ab));
      total = ab.byteLength;
    }

    if (total === 0) {
      return { ok: false, status: 400, error: "Скачанный файл записи пуст" };
    }

    const buffer = Buffer.concat(chunks);
    const detected = detectAudioMagicBytes(buffer);
    if (!detected) {
      return {
        ok: false,
        status: 400,
        error: "Скачанный файл не является поддерживаемой аудиозаписью",
      };
    }

    return {
      ok: true,
      buffer,
      canonicalExt: detected,
      mimeType: CANONICAL_MIME_MAP[detected],
      safeDisplayName: `webhook-call.${detected}`,
    };
  }

  return { ok: false, status: 400, error: "Не удалось скачать аудиозапись" };
}

async function resolveWebhookManager(
  workspaceId: string,
  incoming: NormalizedIncomingCall
): Promise<{ managerId: string | null; managerName: string | null }> {
  if (incoming.managerId) {
    const member = await prisma.tenantUser.findFirst({
      where: { id: incoming.managerId, workspaceId },
      select: { id: true, name: true },
    });
    if (member) return { managerId: member.id, managerName: member.name };
  }

  if (incoming.managerEmail) {
    const member = await prisma.tenantUser.findFirst({
      where: { email: incoming.managerEmail, workspaceId },
      select: { id: true, name: true },
    });
    if (member) return { managerId: member.id, managerName: member.name };
  }

  if (incoming.managerExternalId) {
    if (incoming.source === "bitrix24") {
      const bUser = await prisma.bitrixUser
        .findUnique({
          where: { bitrixUserId: incoming.managerExternalId },
          select: { name: true, email: true },
        })
        .catch(() => null);
      if (bUser?.email) {
        const tenantMember = await prisma.tenantUser
          .findFirst({
            where: { email: bUser.email.toLowerCase(), workspaceId },
            select: { id: true, name: true },
          })
          .catch(() => null);
        if (tenantMember) return { managerId: tenantMember.id, managerName: tenantMember.name };
      }
      if (bUser?.name) return { managerId: null, managerName: bUser.name };
    }

    if (incoming.source === "amocrm") {
      const amoIdNum = Number(incoming.managerExternalId);
      if (Number.isInteger(amoIdNum) && amoIdNum > 0) {
        const aUser = await prisma.amoUser
          .findUnique({
            where: { amoUserId: amoIdNum },
            select: { name: true, email: true },
          })
          .catch(() => null);
        if (aUser?.email) {
          const tenantMember = await prisma.tenantUser
            .findFirst({
              where: { email: aUser.email.toLowerCase(), workspaceId },
              select: { id: true, name: true },
            })
            .catch(() => null);
          if (tenantMember) return { managerId: tenantMember.id, managerName: tenantMember.name };
        }
        if (aUser?.name) return { managerId: null, managerName: aUser.name };
      }
    }
  }

  return { managerId: null, managerName: incoming.managerName };
}

/** Ставит входящий звонок в асинхронную очередь (с защитой от дублей по externalCallId). */
export async function enqueueIncomingCallWebhook(params: {
  workspaceId: string;
  incoming: NormalizedIncomingCall;
  config: CallWebhookStoredConfig;
  uploadedById?: string;
}): Promise<{ ok: true; duplicate: boolean; callId: string }> {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const { incoming, config } = params;

  if (incoming.externalCallId) {
    const existing = await prisma.salesCallAudit.findFirst({
      where: {
        workspaceId,
        source: incoming.source,
        externalCallId: incoming.externalCallId,
      },
      select: { id: true },
    });
    if (existing) {
      return { ok: true, duplicate: true, callId: existing.id };
    }
  }

  const mgr = await resolveWebhookManager(workspaceId, incoming);
  const preset = incoming.checklistPreset ?? config.defaultPreset;
  const dealKzt = incoming.estimatedDealKzt ?? config.defaultDealKzt;

  const created = await prisma.salesCallAudit.create({
    data: {
      workspaceId,
      uploadedById: params.uploadedById || `webhook:${incoming.source}`,
      managerId: mgr.managerId,
      managerName: mgr.managerName,
      source: incoming.source,
      externalCallId: incoming.externalCallId,
      dealId: incoming.dealId,
      clientLabel: incoming.clientLabel,
      filename: incoming.recordingUrl ? `${incoming.source}-call` : `${incoming.source}-transcript.txt`,
      mimeType: incoming.recordingUrl ? "application/octet-stream" : "text/plain",
      sizeBytes: incoming.transcriptText ? Buffer.byteLength(incoming.transcriptText, "utf8") : 0,
      durationSec: incoming.durationSec,
      checklistPreset: preset,
      status: "queued",
      transcriptText: incoming.transcriptText ? maskCallPiiForLlm(incoming.transcriptText) : "",
      recordingUrl: incoming.recordingUrl,
      attempts: 0,
      nextAttemptAt: new Date(),
      score: 0,
      isLostOpportunity: false,
      estimatedLossKzt: dealKzt,
      summary: "Ожидает разбора в очереди",
      recommendations: [],
    },
    select: { id: true },
  });

  return { ok: true, duplicate: false, callId: created.id };
}

function getTelegramBotToken(): string {
  return process.env.ADMIN_BOT_TOKEN?.trim() || process.env.CLIENT_BOT_TOKEN?.trim() || "";
}

export function isTelegramBotConfiguredForCalls(): boolean {
  return Boolean(getTelegramBotToken());
}

/** Безопасная отправка обычного текстового сообщения в Telegram (без parse_mode, без инъекций). */
export async function sendTelegramCallMessage(params: {
  chatId: string;
  text: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const token = getTelegramBotToken();
  if (!token) {
    return { ok: false, status: 503, error: "ADMIN_BOT_TOKEN не настроен на сервере" };
  }
  if (!TELEGRAM_CHAT_ID_RE.test(params.chatId.trim())) {
    return { ok: false, status: 400, error: "Некорректный Telegram Chat ID" };
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: params.chatId.trim(),
        text: params.text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, status: 502, error: "Telegram API отклонил отправку сообщения" };
    }
    return { ok: true };
  } catch {
    return { ok: false, status: 504, error: "Telegram API недоступен" };
  }
}

function buildAuditCabinetUrl(): string {
  const base = (
    process.env.AGENT_PUBLIC_URL?.trim() ||
    process.env.AGENT_WEB_PUBLIC_URL?.trim() ||
    "https://agent.ai-pro-school.kz"
  ).replace(/\/$/, "");
  return `${base}/crm/audit?tab=calls`;
}

export async function maybeSendCallAlertToTelegram(params: {
  config: CallWebhookStoredConfig;
  call: {
    id: string;
    managerName: string | null;
    clientLabel: string | null;
    score: number;
    isLostOpportunity: boolean;
    estimatedLossKzt: number | null;
    summary: string;
  };
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const { config, call } = params;
  if (!config.telegramAlertsEnabled || !config.telegramChatId) return false;
  if (!call.isLostOpportunity && call.score >= config.alertScoreThreshold) return false;

  const lossPart =
    call.isLostOpportunity && call.estimatedLossKzt
      ? `\nПотенциальная потеря: ${new Intl.NumberFormat("ru-RU").format(call.estimatedLossKzt)} ₸`
      : "";
  const text =
    `⚠️ Слабый звонок (${call.score}/100)\n` +
    `Менеджер: ${call.managerName || "не указан"}\n` +
    `Клиент: ${call.clientLabel || "без метки"}${lossPart}\n` +
    `Резюме: ${call.summary.slice(0, 350)}\n` +
    `Открыть разбор: ${buildAuditCabinetUrl()}`;

  const sent = await sendTelegramCallMessage({
    chatId: config.telegramChatId,
    text,
    fetchImpl: params.fetchImpl,
  });
  return sent.ok;
}

/** Обрабатывает пачку звонков со статусом queued. Безопасна для параллельного вызова. */
export async function processQueuedCallAudits(opts?: {
  workspaceId?: string;
  limit?: number;
  now?: Date;
  downloader?: typeof downloadCallRecordingSafe;
  transcriber?: CallTranscriberFn;
  evaluator?: CallEvaluatorFn;
  telegramFetch?: typeof fetch;
}): Promise<{ processed: number; completed: number; requeued: number; failed: number }> {
  const limit = Math.max(1, Math.min(20, opts?.limit ?? 5));
  const now = opts?.now ?? new Date();
  const stuckBefore = new Date(now.getTime() - STUCK_PROCESSING_MS);

  // Освобождаем зависшие processing-записи старше 10 минут
  await prisma.salesCallAudit
    .updateMany({
      where: {
        status: "processing",
        updatedAt: { lt: stuckBefore },
        attempts: { lt: MAX_QUEUE_ATTEMPTS },
        ...(opts?.workspaceId ? { workspaceId: normalizeWorkspaceId(opts.workspaceId) } : {}),
      },
      data: {
        status: "queued",
        nextAttemptAt: now,
      },
    })
    .catch(() => {});

  const candidates = await prisma.salesCallAudit.findMany({
    where: {
      status: "queued",
      attempts: { lt: MAX_QUEUE_ATTEMPTS },
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
      ...(opts?.workspaceId ? { workspaceId: normalizeWorkspaceId(opts.workspaceId) } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  const downloader = opts?.downloader ?? downloadCallRecordingSafe;
  const transcriber = opts?.transcriber ?? defaultTranscribeCallAudio;
  const evaluator = opts?.evaluator ?? defaultEvaluateCallTranscript;

  let processed = 0;
  let completed = 0;
  let requeued = 0;
  let failed = 0;

  for (const item of candidates) {
    // Атомарный захват записи, чтобы исключить двойную обработку между воркерами
    const claimed = await prisma.salesCallAudit.updateMany({
      where: { id: item.id, status: "queued" },
      data: {
        status: "processing",
        attempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) continue;

    processed += 1;
    const attemptNum = item.attempts + 1;
    const cfg = await getCallWebhookConfig(item.workspaceId).catch(() => defaultConfig());

    try {
      let transcriptText = (item.transcriptText || "").trim();
      let filename = item.filename;
      let mimeType = item.mimeType;
      let sizeBytes = item.sizeBytes;

      if (item.recordingUrl && transcriptText.length < MIN_TRANSCRIPT_CHARS) {
        const dl = await downloader(item.recordingUrl, {
          allowedHosts: cfg.allowedRecordingHosts,
        });
        if (!dl.ok) {
          throw { status: dl.status, message: dl.error };
        }
        filename = dl.safeDisplayName;
        mimeType = dl.mimeType;
        sizeBytes = dl.buffer.length;

        const tr = await transcriber({
          buffer: dl.buffer,
          canonicalExt: dl.canonicalExt,
        });
        if (!tr.ok) {
          throw { status: tr.status, message: tr.error };
        }
        transcriptText = tr.text.trim();
      }

      if (transcriptText.length < MIN_TRANSCRIPT_CHARS) {
        throw {
          status: 400,
          message: `Расшифровка слишком короткая (минимум ${MIN_TRANSCRIPT_CHARS} символов)`,
        };
      }
      if (transcriptText.length > MAX_TRANSCRIPT_CHARS) {
        transcriptText = transcriptText.slice(0, MAX_TRANSCRIPT_CHARS);
      }

      const masked = maskCallPiiForLlm(transcriptText);
      const preset = normalizeChecklistPreset(item.checklistPreset);
      const evalRes = await evaluator({ maskedTranscript: masked, preset });

      const dealKzt = item.estimatedLossKzt ?? cfg.defaultDealKzt;
      const estimatedLossKzt = evalRes.isLostOpportunity && dealKzt ? dealKzt : null;

      await prisma.salesCallAudit.update({
        where: { id: item.id },
        data: {
          status: "completed",
          filename,
          mimeType,
          sizeBytes,
          transcriptText: masked,
          dialogueJson: evalRes.dialogue as never,
          score: evalRes.score,
          isLostOpportunity: evalRes.isLostOpportunity,
          estimatedLossKzt,
          checklistJson: evalRes.checklist as never,
          mistakesJson: evalRes.mistakes as never,
          missedObjections: evalRes.missedObjections,
          summary: evalRes.summary,
          recommendations: evalRes.recommendations,
          // Затираем ссылку на запись после успешной обработки
          recordingUrl: null,
          nextAttemptAt: null,
          errorMessage: null,
        },
      });

      completed += 1;

      await maybeSendCallAlertToTelegram({
        config: cfg,
        call: {
          id: item.id,
          managerName: item.managerName,
          clientLabel: item.clientLabel,
          score: evalRes.score,
          isLostOpportunity: evalRes.isLostOpportunity,
          estimatedLossKzt,
          summary: evalRes.summary,
        },
        fetchImpl: opts?.telegramFetch,
      }).catch(() => {});
    } catch (rawErr) {
      const errObj = rawErr as { status?: number; message?: string };
      const status = typeof errObj?.status === "number" ? errObj.status : 500;
      const errMsg = (
        typeof errObj?.message === "string" && errObj.message.trim()
          ? errObj.message.trim()
          : rawErr instanceof Error
            ? rawErr.message
            : "Не удалось обработать звонок"
      ).slice(0, 400);

      const isRetryable = status === 503 || status === 504 || status === 502 || status >= 500;
      if (isRetryable && attemptNum < MAX_QUEUE_ATTEMPTS) {
        await prisma.salesCallAudit.update({
          where: { id: item.id },
          data: {
            status: "queued",
            nextAttemptAt: new Date(now.getTime() + attemptNum * 120_000),
            errorMessage: errMsg,
          },
        });
        requeued += 1;
      } else {
        const shouldClearUrl = status === 400 || status === 413;
        await prisma.salesCallAudit.update({
          where: { id: item.id },
          data: {
            status: "failed",
            nextAttemptAt: null,
            errorMessage: errMsg,
            ...(shouldClearUrl ? { recordingUrl: null } : {}),
          },
        });
        failed += 1;
      }
    }
  }

  return { processed, completed, requeued, failed };
}

/** Ручной повтор разбора звонка со статусом failed (только admin тенанта). */
export async function retryFailedCallAuditForActor(
  actor: CrmActor,
  id: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (actor.role !== "admin") {
    return { ok: false, status: 403, error: "Повторять разбор может только admin тенанта" };
  }
  const existing = await prisma.salesCallAudit.findUnique({
    where: { id },
    select: {
      id: true,
      workspaceId: true,
      recordingUrl: true,
      transcriptText: true,
    },
  });
  if (!existing || existing.workspaceId !== actor.workspaceId) {
    return { ok: false, status: 404, error: "Разбор звонка не найден" };
  }
  if (!existing.recordingUrl && (!existing.transcriptText || existing.transcriptText.length < MIN_TRANSCRIPT_CHARS)) {
    return {
      ok: false,
      status: 400,
      error: "У записи нет ссылки на аудио или расшифровки для повтора",
    };
  }

  await prisma.salesCallAudit.update({
    where: { id: existing.id },
    data: {
      status: "queued",
      attempts: 0,
      nextAttemptAt: new Date(),
      errorMessage: null,
    },
  });

  return { ok: true };
}

export async function getCallQueueStats(workspaceIdRaw: string) {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const grouped = await prisma.salesCallAudit.groupBy({
    by: ["status"],
    where: {
      workspaceId,
      status: { in: ["queued", "processing", "failed"] },
    },
    _count: { _all: true },
  });
  const counts = { queued: 0, processing: 0, failed: 0 };
  for (const row of grouped) {
    if (row.status === "queued") counts.queued = row._count._all;
    else if (row.status === "processing") counts.processing = row._count._all;
    else if (row.status === "failed") counts.failed = row._count._all;
  }
  return counts;
}

/** Собирает и отправляет ежедневную сводку по звонкам в Telegram РОПу. */
export async function sendCallAuditDailyDigest(params: {
  workspaceId: string;
  hours?: number;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; totalCalls: number; avgScore: number; lostCount: number }
  | { ok: false; status: number; error: string }
> {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const cfg = await getCallWebhookConfig(workspaceId);
  if (!cfg.telegramChatId) {
    return {
      ok: false,
      status: 400,
      error: "Не указан Telegram Chat ID в настройках автоприёма звонков",
    };
  }

  const hours = Math.max(1, Math.min(168, Math.round(params.hours ?? 24)));
  const since = new Date(Date.now() - hours * 60 * 60 * 1000);

  const rows = await prisma.salesCallAudit.findMany({
    where: {
      workspaceId,
      status: "completed",
      createdAt: { gte: since },
    },
    orderBy: { score: "asc" },
    take: 200,
  });

  const totalCalls = rows.length;
  const avgScore =
    totalCalls > 0 ? Math.round(rows.reduce((a, r) => a + r.score, 0) / totalCalls) : 0;
  const lostRows = rows.filter((r) => r.isLostOpportunity);
  const totalLossKzt = lostRows.reduce((a, r) => a + (r.estimatedLossKzt || 0), 0);

  const mgrMap = new Map<string, { name: string; count: number; scoreSum: number; lost: number }>();
  for (const r of rows) {
    const name = (r.managerName || "Без менеджера").trim();
    const key = r.managerId || `name:${name.toLowerCase()}`;
    const prev = mgrMap.get(key) || { name, count: 0, scoreSum: 0, lost: 0 };
    prev.count += 1;
    prev.scoreSum += r.score;
    if (r.isLostOpportunity) prev.lost += 1;
    mgrMap.set(key, prev);
  }

  const mgrLines = Array.from(mgrMap.values())
    .sort((a, b) => Math.round(b.scoreSum / b.count) - Math.round(a.scoreSum / a.count))
    .slice(0, 8)
    .map(
      (m) =>
        `• ${m.name}: ${Math.round(m.scoreSum / m.count)}/100 (${m.count} зв., потерь: ${m.lost})`
    );

  const worstLines = rows
    .slice(0, 3)
    .map(
      (r) =>
        `• ${r.score}/100 — ${r.managerName || "Без менеджера"} (${r.clientLabel || r.filename})`
    );

  const text =
    totalCalls === 0
      ? `📞 Сводка по звонкам за ${hours} ч\nЗа этот период завершённых разборов нет.\n${buildAuditCabinetUrl()}`
      : `📞 Сводка по звонкам за ${hours} ч\n` +
        `Разобрано звонков: ${totalCalls}\n` +
        `Средний балл: ${avgScore}/100\n` +
        `Потерянных сделок: ${lostRows.length}` +
        (totalLossKzt > 0
          ? ` (≈ ${new Intl.NumberFormat("ru-RU").format(totalLossKzt)} ₸)`
          : "") +
        (mgrLines.length > 0 ? `\n\nРейтинг менеджеров:\n${mgrLines.join("\n")}` : "") +
        (worstLines.length > 0 ? `\n\nПроверить в первую очередь:\n${worstLines.join("\n")}` : "") +
        `\n\nКабинет: ${buildAuditCabinetUrl()}`;

  const sent = await sendTelegramCallMessage({
    chatId: cfg.telegramChatId,
    text,
    fetchImpl: params.fetchImpl,
  });
  if (!sent.ok) return sent;

  return { ok: true, totalCalls, avgScore, lostCount: lostRows.length };
}

/** Возвращает локальные дату (YYYY-MM-DD) и время (HH:MM) в указанном часовом поясе. */
export function getLocalDateAndTime(
  now: Date,
  timeZoneRaw: string
): { date: string; time: string } {
  const timeZone = ALLOWED_DIGEST_TIMEZONES.has(timeZoneRaw) ? timeZoneRaw : "Asia/Almaty";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    hourCycle: "h23",
  }).formatToParts(now);

  const pick = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const year = pick("year");
  const month = pick("month");
  const day = pick("day");
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  const minute = pick("minute");

  return {
    date: `${year}-${month}-${day}`,
    time: `${hour}:${minute}`,
  };
}

/**
 * Автоматически отправляет ежедневную сводку по звонкам в Telegram для всех workspace,
 * у которых включено расписание и ещё не отправлялось сегодня (по их часовому поясу).
 */
export async function processScheduledCallDigests(opts?: {
  now?: Date;
  fetchImpl?: typeof fetch;
}): Promise<{ checked: number; sent: number; skipped: number; errors: number }> {
  const now = opts?.now ?? new Date();
  const modules = await prisma.workspaceModule.findMany({
    where: {
      moduleKey: "sales_ai_audit",
      enabled: true,
    },
    select: {
      workspaceId: true,
      config: true,
    },
  });

  let checked = 0;
  let sent = 0;
  let skipped = 0;
  let errors = 0;

  for (const mod of modules) {
    checked += 1;
    const rootConfig = asRecord(mod.config);
    const cfg = normalizeStoredConfig(rootConfig.callWebhook);

    if (!cfg.dailyDigestEnabled || !cfg.telegramChatId) {
      skipped += 1;
      continue;
    }

    const local = getLocalDateAndTime(now, cfg.dailyDigestTimezone);
    if (cfg.lastDailyDigestDate === local.date || local.time < cfg.dailyDigestTime) {
      skipped += 1;
      continue;
    }

    try {
      const res = await sendCallAuditDailyDigest({
        workspaceId: mod.workspaceId,
        hours: 24,
        fetchImpl: opts?.fetchImpl,
      });
      if (!res.ok) {
        errors += 1;
        continue;
      }

      await prisma.workspaceModule.update({
        where: {
          workspaceId_moduleKey: {
            workspaceId: mod.workspaceId,
            moduleKey: "sales_ai_audit",
          },
        },
        data: {
          config: {
            ...rootConfig,
            callWebhook: {
              ...cfg,
              lastDailyDigestDate: local.date,
            },
          } as never,
        },
      });
      sent += 1;
    } catch {
      errors += 1;
    }
  }

  return { checked, sent, skipped, errors };
}
