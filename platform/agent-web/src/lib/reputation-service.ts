import crypto from "node:crypto";
import net from "node:net";
import type { CrmActor } from "@/lib/crm-auth";
import {
  areWazzupCredentialsConfigured,
  getWazzupConfig,
  sendWazzupTextMessage,
} from "@/lib/integrations/meta/wazzup";
import {
  areWhatsAppCredentialsConfigured,
  sendWhatsAppTextMessage,
} from "@/lib/integrations/meta/whatsapp";
import { prisma } from "@/lib/prisma";
import { maskCallPiiForLlm } from "@/lib/sales-call-audit-service";
import {
  isPrivateOrReservedIp,
  isTelegramBotConfiguredForCalls,
  sendTelegramCallMessage,
} from "@/lib/sales-call-webhook-service";
import {
  isWorkspaceModuleEnabled,
  normalizeWorkspaceId,
  setWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

export const DEFAULT_REPUTATION_WELCOME =
  "Как прошёл ваш визит? Поставьте оценку от 1 до 5";
export const DEFAULT_REPUTATION_WHATSAPP_TEMPLATE =
  "Здравствуйте{namePart}! Благодарим за визит в {brandName}. Оцените, пожалуйста, нашу работу за 10 секунд: {reviewUrl}";

const TELEGRAM_CHAT_ID_RE = /^-?\d{5,20}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{12,64}$/;
const MAX_LIST_ROWS = 100;
const PUBLIC_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const PUBLIC_RATE_LIMIT_MAX = 20;
const WEBHOOK_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const WEBHOOK_RATE_LIMIT_MAX = 60;
const MAX_RATE_KEYS = 5_000;

export type ReputationWhatsappChannel = "auto" | "wazzup" | "whatsapp" | "none";
export type ReputationPlatformKey = "2gis" | "google" | "yandex";

export type ReputationStoredConfig = {
  brandName: string;
  welcomeQuestion: string;
  positiveMinRating: number;
  twoGisUrl: string | null;
  googleMapsUrl: string | null;
  yandexMapsUrl: string | null;
  autoSendOnCrmWon: boolean;
  whatsappChannel: ReputationWhatsappChannel;
  whatsappTemplate: string;
  telegramAlertsEnabled: boolean;
  telegramChatId: string | null;
  webhookEnabled: boolean;
  webhookSecretSha256: string | null;
  webhookSecretLast4: string | null;
};

export type ReputationPublicConfig = Omit<ReputationStoredConfig, "webhookSecretSha256"> & {
  webhookSecretConfigured: boolean;
};

export type ReputationPlatformLink = {
  key: ReputationPlatformKey;
  label: string;
  url: string;
};

export type NegativeFeedbackAnalysis = {
  issueCategory: string;
  aiDraftReply: string;
};

export type NegativeFeedbackEvaluatorFn = (params: {
  maskedFeedback: string;
  rating: number;
  brandName: string;
  branchName?: string | null;
}) => Promise<NegativeFeedbackAnalysis>;

export type ReputationSummary = {
  total: number;
  pending: number;
  positive: number;
  intercepted: number;
  resolved: number;
  redirectedClicks: number;
  avgRating: number | null;
  topCategories: Array<{ category: string; count: number }>;
};

function defaultConfig(): ReputationStoredConfig {
  return {
    brandName: "Наша компания",
    welcomeQuestion: DEFAULT_REPUTATION_WELCOME,
    positiveMinRating: 4,
    twoGisUrl: null,
    googleMapsUrl: null,
    yandexMapsUrl: null,
    autoSendOnCrmWon: false,
    whatsappChannel: "auto",
    whatsappTemplate: DEFAULT_REPUTATION_WHATSAPP_TEMPLATE,
    telegramAlertsEnabled: false,
    telegramChatId: null,
    webhookEnabled: false,
    webhookSecretSha256: null,
    webhookSecretLast4: null,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function cleanStr(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

/**
 * Жёсткая проверка внешних ссылок на 2ГИС / Google Maps / Яндекс Карты:
 * только https://, без credentials, без localhost/.local/.internal и приватных IP.
 */
export function validateSafeExternalReviewUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== "443") return null;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }
  if (net.isIP(host) !== 0 && isPrivateOrReservedIp(host)) {
    return null;
  }

  return parsed.toString();
}

function normalizeWhatsappChannel(raw: unknown): ReputationWhatsappChannel {
  if (raw === "wazzup" || raw === "whatsapp" || raw === "none" || raw === "auto") {
    return raw;
  }
  return "auto";
}

function normalizeStoredConfig(raw: unknown): ReputationStoredConfig {
  const r = asRecord(raw);
  const base = defaultConfig();
  const minRatingNum = Number(r.positiveMinRating);
  const positiveMinRating = minRatingNum === 5 ? 5 : 4;
  const chatId =
    typeof r.telegramChatId === "string" && TELEGRAM_CHAT_ID_RE.test(r.telegramChatId.trim())
      ? r.telegramChatId.trim()
      : null;
  const secretSha =
    typeof r.webhookSecretSha256 === "string" && /^[a-f0-9]{64}$/i.test(r.webhookSecretSha256.trim())
      ? r.webhookSecretSha256.trim().toLowerCase()
      : null;
  const secretLast4 =
    typeof r.webhookSecretLast4 === "string" && r.webhookSecretLast4.trim()
      ? r.webhookSecretLast4.trim().slice(-4)
      : null;

  return {
    brandName: cleanStr(r.brandName, 120) || base.brandName,
    welcomeQuestion: cleanStr(r.welcomeQuestion, 240) || base.welcomeQuestion,
    positiveMinRating,
    twoGisUrl: validateSafeExternalReviewUrl(r.twoGisUrl),
    googleMapsUrl: validateSafeExternalReviewUrl(r.googleMapsUrl),
    yandexMapsUrl: validateSafeExternalReviewUrl(r.yandexMapsUrl),
    autoSendOnCrmWon: Boolean(r.autoSendOnCrmWon),
    whatsappChannel: normalizeWhatsappChannel(r.whatsappChannel),
    whatsappTemplate: cleanStr(r.whatsappTemplate, 600) || base.whatsappTemplate,
    telegramAlertsEnabled: Boolean(r.telegramAlertsEnabled),
    telegramChatId: chatId,
    webhookEnabled: Boolean(r.webhookEnabled),
    webhookSecretSha256: secretSha,
    webhookSecretLast4: secretLast4,
  };
}

export function toPublicReputationConfig(cfg: ReputationStoredConfig): ReputationPublicConfig {
  const { webhookSecretSha256: _omit, ...rest } = cfg;
  return {
    ...rest,
    webhookSecretConfigured: Boolean(cfg.webhookSecretSha256),
  };
}

export function hashReputationWebhookSecret(plain: string): string {
  return crypto.createHash("sha256").update(plain, "utf8").digest("hex");
}

export function verifyReputationWebhookSecret(
  storedHash: string | null,
  provided: string
): boolean {
  if (!storedHash || !/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  const clean = provided.trim();
  if (!clean) return false;
  const providedHash = hashReputationWebhookSecret(clean);
  const a = Buffer.from(storedHash.toLowerCase(), "hex");
  const b = Buffer.from(providedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function getReputationConfig(
  workspaceIdRaw: string
): Promise<ReputationStoredConfig> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const row = await prisma.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: { workspaceId, moduleKey: "ai_reputation" },
    },
    select: { config: true },
  });
  const root = asRecord(row?.config);
  return normalizeStoredConfig(root.reputation);
}

export async function updateReputationConfig(params: {
  workspaceId: string;
  actorEmail: string;
  patch: Partial<{
    brandName: string;
    welcomeQuestion: string;
    positiveMinRating: number;
    twoGisUrl: string | null;
    googleMapsUrl: string | null;
    yandexMapsUrl: string | null;
    autoSendOnCrmWon: boolean;
    whatsappChannel: string;
    whatsappTemplate: string;
    telegramAlertsEnabled: boolean;
    telegramChatId: string | null;
    webhookEnabled: boolean;
  }>;
  rotateSecret?: boolean;
}): Promise<{ config: ReputationPublicConfig; generatedSecret?: string }> {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const existingRow = await prisma.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: { workspaceId, moduleKey: "ai_reputation" },
    },
    select: { enabled: true, config: true },
  });

  const existingRoot = asRecord(existingRow?.config);
  const next: ReputationStoredConfig = { ...normalizeStoredConfig(existingRoot.reputation) };

  if (typeof params.patch.brandName === "string" && params.patch.brandName.trim()) {
    next.brandName = params.patch.brandName.trim().slice(0, 120);
  }
  if (typeof params.patch.welcomeQuestion === "string" && params.patch.welcomeQuestion.trim()) {
    next.welcomeQuestion = params.patch.welcomeQuestion.trim().slice(0, 240);
  }
  if (params.patch.positiveMinRating !== undefined) {
    next.positiveMinRating = Number(params.patch.positiveMinRating) === 5 ? 5 : 4;
  }
  if (params.patch.twoGisUrl !== undefined) {
    next.twoGisUrl = params.patch.twoGisUrl
      ? validateSafeExternalReviewUrl(params.patch.twoGisUrl)
      : null;
  }
  if (params.patch.googleMapsUrl !== undefined) {
    next.googleMapsUrl = params.patch.googleMapsUrl
      ? validateSafeExternalReviewUrl(params.patch.googleMapsUrl)
      : null;
  }
  if (params.patch.yandexMapsUrl !== undefined) {
    next.yandexMapsUrl = params.patch.yandexMapsUrl
      ? validateSafeExternalReviewUrl(params.patch.yandexMapsUrl)
      : null;
  }
  if (typeof params.patch.autoSendOnCrmWon === "boolean") {
    next.autoSendOnCrmWon = params.patch.autoSendOnCrmWon;
  }
  if (params.patch.whatsappChannel !== undefined) {
    next.whatsappChannel = normalizeWhatsappChannel(params.patch.whatsappChannel);
  }
  if (typeof params.patch.whatsappTemplate === "string" && params.patch.whatsappTemplate.trim()) {
    next.whatsappTemplate = params.patch.whatsappTemplate.trim().slice(0, 600);
  }
  if (typeof params.patch.telegramAlertsEnabled === "boolean") {
    next.telegramAlertsEnabled = params.patch.telegramAlertsEnabled;
  }
  if (params.patch.telegramChatId !== undefined) {
    const rawChat = (params.patch.telegramChatId || "").trim();
    next.telegramChatId = TELEGRAM_CHAT_ID_RE.test(rawChat) ? rawChat : null;
  }
  if (typeof params.patch.webhookEnabled === "boolean") {
    next.webhookEnabled = params.patch.webhookEnabled;
  }

  let generatedSecret: string | undefined;
  if (params.rotateSecret) {
    generatedSecret = crypto.randomBytes(24).toString("hex");
    next.webhookSecretSha256 = hashReputationWebhookSecret(generatedSecret);
    next.webhookSecretLast4 = generatedSecret.slice(-4);
  }

  await setWorkspaceModuleEnabled({
    workspaceId,
    moduleKey: "ai_reputation",
    enabled: existingRow ? existingRow.enabled : true,
    config: { ...existingRoot, reputation: next },
    actor: params.actorEmail,
  });

  return {
    config: toPublicReputationConfig(next),
    ...(generatedSecret ? { generatedSecret } : {}),
  };
}

// Простые sliding-window rate-limit'ы в памяти
const publicRateBuckets = new Map<string, number[]>();
const webhookRateBuckets = new Map<string, number[]>();

function checkBucket(
  map: Map<string, number[]>,
  key: string,
  windowMs: number,
  maxReq: number,
  now: number
): { allowed: boolean; retryAfterSec: number } {
  const cutoff = now - windowMs;
  for (const [k, list] of map) {
    const alive = list.filter((ts) => ts > cutoff);
    if (alive.length === 0) map.delete(k);
    else if (alive.length !== list.length) map.set(k, alive);
  }
  while (map.size > MAX_RATE_KEYS) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
  const existing = (map.get(key) || []).filter((ts) => ts > cutoff);
  if (existing.length >= maxReq) {
    const oldestTs = existing[0] ?? now;
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000)),
    };
  }
  existing.push(now);
  map.set(key, existing);
  return { allowed: true, retryAfterSec: 0 };
}

export function checkPublicReviewRateLimit(key: string, now = Date.now()) {
  return checkBucket(publicRateBuckets, key, PUBLIC_RATE_LIMIT_WINDOW_MS, PUBLIC_RATE_LIMIT_MAX, now);
}

export function checkReputationWebhookRateLimit(workspaceId: string, now = Date.now()) {
  return checkBucket(webhookRateBuckets, workspaceId, WEBHOOK_RATE_LIMIT_WINDOW_MS, WEBHOOK_RATE_LIMIT_MAX, now);
}

export function clearReputationRateLimits() {
  publicRateBuckets.clear();
  webhookRateBuckets.clear();
}

export function generateReviewToken(): string {
  return crypto.randomBytes(18).toString("base64url");
}

export function maskPhoneLast4(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length < 4) return null;
  return `***${digits.slice(-4)}`;
}

export function buildPublicReviewUrl(token: string, origin?: string | null): string {
  let safeOrigin: string | null = null;
  if (origin && typeof origin === "string" && origin.trim()) {
    try {
      const parsed = new URL(origin.trim());
      if (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        !parsed.username &&
        !parsed.password
      ) {
        safeOrigin = parsed.origin;
      }
    } catch {
      safeOrigin = null;
    }
  }
  const base = (
    safeOrigin ||
    process.env.AGENT_PUBLIC_URL?.trim() ||
    process.env.AGENT_WEB_PUBLIC_URL?.trim() ||
    "https://agent.ai-pro-school.kz"
  ).replace(/\/$/, "");
  return `${base}/review/${encodeURIComponent(token)}`;
}

export function getAllowedReviewPlatforms(cfg: ReputationStoredConfig): ReputationPlatformLink[] {
  const list: ReputationPlatformLink[] = [];
  if (cfg.twoGisUrl) list.push({ key: "2gis", label: "Оставить отзыв в 2ГИС", url: cfg.twoGisUrl });
  if (cfg.googleMapsUrl) {
    list.push({ key: "google", label: "Оставить отзыв в Google Maps", url: cfg.googleMapsUrl });
  }
  if (cfg.yandexMapsUrl) {
    list.push({ key: "yandex", label: "Оставить отзыв в Яндекс Картах", url: cfg.yandexMapsUrl });
  }
  return list;
}

function renderWhatsappInvite(params: {
  template: string;
  brandName: string;
  clientName?: string | null;
  reviewUrl: string;
}): string {
  const namePart = params.clientName?.trim() ? `, ${params.clientName.trim()}` : "";
  return params.template
    .replaceAll("{namePart}", namePart)
    .replaceAll("{brandName}", params.brandName)
    .replaceAll("{reviewUrl}", params.reviewUrl)
    .trim();
}

/**
 * Имя для обращения в сообщении. У заявки без имени в поле name стоит телефон, ник,
 * «Новый лид» или название сделки: такое клиенту не пишем.
 */
export function inviteGreetingName(
  name: string | null | undefined,
  dealTitle?: string | null
): string | null {
  const clean = name?.trim();
  if (!clean || clean === dealTitle?.trim()) return null;
  if (/[\d@_:]/.test(clean) || /^(новый лид|клиент|лид|сделка|заявка)(\s|$)/i.test(clean)) return null;
  return clean;
}

/**
 * Записывает запрос отзыва до отправки сообщения. Номер записи строится из номера заказа,
 * поэтому при одновременных событиях запишется только одно, и клиент получит одно сообщение.
 * Возвращает null, если такой запрос уже есть.
 */
async function reserveReputationRequest(data: {
  workspaceId: string;
  token: string;
  source: "webhook" | "crm_won";
  externalOrderId: string | null;
  dealId: string | null;
  clientName: string | null;
  clientPhoneMasked: string | null;
  branchName?: string | null;
}): Promise<{ id: string } | null> {
  const id = data.externalOrderId
    ? `rep_${crypto
        .createHash("sha256")
        .update(JSON.stringify([data.workspaceId, data.source, data.externalOrderId]))
        .digest("hex")
        .slice(0, 40)}`
    : undefined;
  try {
    return await prisma.reputationRequest.create({
      data: { ...data, ...(id ? { id } : {}), channel: "link", deliveryStatus: "ready", status: "pending" },
      select: { id: true },
    });
  } catch (error) {
    if (id && (error as { code?: string } | null)?.code === "P2002") return null;
    throw error;
  }
}

async function sendReputationInviteViaWhatsApp(params: {
  phone: string;
  text: string;
  channel: ReputationWhatsappChannel;
}): Promise<{ channel: string; deliveryStatus: string; deliveryError: string | null }> {
  const digits = params.phone.replace(/\D/g, "");
  if (digits.length < 10) {
    return {
      channel: "link",
      deliveryStatus: "skipped",
      deliveryError: "Некорректный номер телефона для WhatsApp",
    };
  }
  if (params.channel === "none") {
    return { channel: "link", deliveryStatus: "ready", deliveryError: null };
  }

  const useWazzup =
    params.channel === "wazzup" ||
    (params.channel === "auto" && areWazzupCredentialsConfigured());
  const useWhatsapp =
    params.channel === "whatsapp" ||
    (params.channel === "auto" && !useWazzup && areWhatsAppCredentialsConfigured());

  try {
    if (useWazzup) {
      const wzCfg = getWazzupConfig();
      const res = await sendWazzupTextMessage({
        channelId: wzCfg.channelId,
        chatType: "whatsapp",
        chatId: digits,
        text: params.text,
      });
      if (res.ok) return { channel: "wazzup", deliveryStatus: "sent", deliveryError: null };
      return {
        channel: "wazzup",
        deliveryStatus: "failed",
        deliveryError: (res.error || "Ошибка отправки через Wazzup").slice(0, 300),
      };
    }

    if (useWhatsapp) {
      const res = await sendWhatsAppTextMessage({
        to: digits,
        text: params.text,
      });
      if (res.ok) return { channel: "whatsapp", deliveryStatus: "sent", deliveryError: null };
      return {
        channel: "whatsapp",
        deliveryStatus: "failed",
        deliveryError: (res.error || "Ошибка отправки через WhatsApp").slice(0, 300),
      };
    }

    return {
      channel: "link",
      deliveryStatus: "ready",
      deliveryError: "Канал WhatsApp не подключён — скопируйте ссылку вручную",
    };
  } catch {
    return {
      channel: "whatsapp",
      deliveryStatus: "failed",
      deliveryError: "Сбой отправки сообщения в WhatsApp",
    };
  }
}

/** Сообщение уже ушло: сбой записи статуса не должен вызвать повтор. */
async function saveInviteDelivery(
  id: string,
  delivery: { channel: string; deliveryStatus: string; deliveryError: string | null }
): Promise<void> {
  await prisma.reputationRequest.update({ where: { id }, data: delivery }).catch((error) => {
    console.error("[reputation] статус отправки не сохранён", {
      id,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
  });
}

/** Детерминированный разбор перехваченного негатива (используется без/при сбое LLM). */
export function fallbackAnalyzeNegativeFeedback(params: {
  maskedFeedback: string;
  rating: number;
  brandName: string;
  branchName?: string | null;
}): NegativeFeedbackAnalysis {
  const lower = params.maskedFeedback.toLowerCase();
  let issueCategory = "Сервис";
  let focusPhrase = "нашу работу в этом визите";

  if (/(ждал|ожидан|опозд|задерж|очеред|долго)/i.test(lower)) {
    issueCategory = "Ожидание";
    focusPhrase = "длительное ожидание";
  } else if (/(груб|хам|отношен|администратор|врач|менеджер|персонал|невежлив)/i.test(lower)) {
    issueCategory = "Персонал";
    focusPhrase = "общение с сотрудником";
  } else if (/(дорог|цен|переплат|чек|счёт|счет|скидк|прайс)/i.test(lower)) {
    issueCategory = "Цена";
    focusPhrase = "вопрос по стоимости";
  } else if (/(качеств|брак|не помог|плохо|больно|передел|грязн|результат)/i.test(lower)) {
    issueCategory = "Качество";
    focusPhrase = "качество услуги";
  } else if (!lower.trim()) {
    issueCategory = "Другое";
    focusPhrase = "ваши впечатления";
  }

  const branchPart = params.branchName?.trim() ? ` (${params.branchName.trim()})` : "";
  const aiDraftReply =
    `Здравствуйте! Благодарим за честную обратную связь о ${params.brandName}${branchPart}. ` +
    `Нам искренне жаль, что вы столкнулись с проблемой (${focusPhrase}). ` +
    `Я руководитель направления — мы уже разбираем ситуацию с командой. ` +
    `Подскажите, пожалуйста, когда вам удобно связаться, чтобы исправить впечатление и предложить решение?`;

  return {
    issueCategory,
    aiDraftReply: aiDraftReply.slice(0, 600),
  };
}

function resolveReputationLlmConfig(): { url: string; apiKey: string; model: string } | null {
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) {
    return {
      apiKey: openRouterKey,
      url: "https://openrouter.ai/api/v1/chat/completions",
      model:
        process.env.SALES_AUDIT_LLM_MODEL?.trim() ||
        process.env.OPENROUTER_MODEL?.trim() ||
        "openai/gpt-4o-mini",
    };
  }
  const openAiKey = process.env.OPENAI_API_KEY?.trim();
  if (openAiKey) {
    const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
      /\/$/,
      ""
    );
    return {
      apiKey: openAiKey,
      url: `${baseUrl}/chat/completions`,
      model: process.env.SALES_AUDIT_LLM_MODEL?.trim() || "gpt-4o-mini",
    };
  }
  return null;
}

const ALLOWED_CATEGORIES = new Set(["Ожидание", "Персонал", "Качество", "Цена", "Сервис", "Другое"]);

export async function evaluateNegativeFeedback(params: {
  maskedFeedback: string;
  rating: number;
  brandName: string;
  branchName?: string | null;
}): Promise<NegativeFeedbackAnalysis> {
  const fallback = fallbackAnalyzeNegativeFeedback(params);
  const cfg = resolveReputationLlmConfig();
  if (!cfg) return fallback;

  try {
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "Ты помощник руководителя по управлению репутацией. " +
              "По жалобе клиента определи категорию строго из списка " +
              '["Ожидание","Персонал","Качество","Цена","Сервис","Другое"] ' +
              "и напиши короткий вежливый черновик ответа от руководителя на русском (до 500 символов) без оправданий и споров. " +
              'Верни строго JSON: {"issueCategory":"...","aiDraftReply":"..."}.',
          },
          {
            role: "user",
            content: JSON.stringify({
              brandName: params.brandName,
              branchName: params.branchName || null,
              rating: params.rating,
              feedback: params.maskedFeedback.slice(0, 2000),
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fallback;
    }

    const data = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const raw = (data.choices?.[0]?.message?.content || "")
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const cat =
      typeof parsed.issueCategory === "string" && ALLOWED_CATEGORIES.has(parsed.issueCategory.trim())
        ? parsed.issueCategory.trim()
        : fallback.issueCategory;
    const draft =
      typeof parsed.aiDraftReply === "string" && parsed.aiDraftReply.trim()
        ? parsed.aiDraftReply.trim().slice(0, 600)
        : fallback.aiDraftReply;

    return { issueCategory: cat, aiDraftReply: draft };
  } catch {
    return fallback;
  }
}

export async function maybeSendReputationNegativeAlert(params: {
  config: ReputationStoredConfig;
  requestRow: {
    clientName: string | null;
    clientPhoneMasked: string | null;
    branchName: string | null;
    rating: number;
    issueCategory: string;
    feedbackText: string;
    aiDraftReply: string;
  };
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const { config, requestRow } = params;
  if (!config.telegramAlertsEnabled || !config.telegramChatId) return false;

  const base = (
    process.env.AGENT_PUBLIC_URL?.trim() ||
    process.env.AGENT_WEB_PUBLIC_URL?.trim() ||
    "https://agent.ai-pro-school.kz"
  ).replace(/\/$/, "");
  const clientPart = [requestRow.clientName, requestRow.clientPhoneMasked]
    .filter(Boolean)
    .join(" · ");
  const text =
    `🚨 Жалоба клиента (${requestRow.rating}★)\n` +
    `Компания: ${config.brandName}` +
    (requestRow.branchName ? ` (${requestRow.branchName})` : "") +
    `\nКлиент: ${clientPart || "не указан"}\n` +
    `Категория: ${requestRow.issueCategory}\n` +
    `Комментарий: ${(requestRow.feedbackText || "без текста").slice(0, 400)}\n\n` +
    `Черновик ответа от ИИ:\n${requestRow.aiDraftReply.slice(0, 500)}\n\n` +
    `Открыть кабинет: ${base}/reputation`;

  const sent = await sendTelegramCallMessage({
    chatId: config.telegramChatId,
    text,
    fetchImpl: params.fetchImpl,
  });
  return sent.ok;
}

export async function getPublicReviewByToken(tokenRaw: string) {
  const token = tokenRaw.trim();
  if (!TOKEN_RE.test(token)) {
    return { ok: false as const, status: 404, error: "Ссылка для оценки не найдена" };
  }

  const row = await prisma.reputationRequest.findUnique({
    where: { token },
  });
  if (!row) {
    return { ok: false as const, status: 404, error: "Ссылка для оценки не найдена" };
  }

  const cfg = await getReputationConfig(row.workspaceId);
  // Ссылки на площадки получает каждый, кто поставил оценку, при любом числе звёзд:
  // Google запрещает собирать отзывы только у довольных клиентов.
  const platforms = row.status === "pending" ? [] : getAllowedReviewPlatforms(cfg);

  return {
    ok: true as const,
    review: {
      brandName: cfg.brandName,
      welcomeQuestion: cfg.welcomeQuestion,
      positiveMinRating: cfg.positiveMinRating,
      clientName: inviteGreetingName(row.clientName),
      branchName: row.branchName,
      status: row.status,
      rating: row.rating,
      platforms,
    },
  };
}

export async function submitPublicReview(params: {
  token: string;
  rating?: unknown;
  feedbackText?: unknown;
  redirectedTo?: unknown;
  evaluator?: NegativeFeedbackEvaluatorFn;
  telegramFetch?: typeof fetch;
}) {
  const token = params.token.trim();
  if (!TOKEN_RE.test(token)) {
    return { ok: false as const, status: 404, error: "Ссылка для оценки не найдена" };
  }

  const row = await prisma.reputationRequest.findUnique({ where: { token } });
  if (!row) {
    return { ok: false as const, status: 404, error: "Ссылка для оценки не найдена" };
  }

  // Фиксация клика по кнопке площадки после оценки
  if (typeof params.redirectedTo === "string" && params.redirectedTo.trim()) {
    const plat = params.redirectedTo.trim().toLowerCase();
    if (row.status !== "pending" && (plat === "2gis" || plat === "google" || plat === "yandex")) {
      await prisma.reputationRequest.update({
        where: { id: row.id },
        data: { redirectedTo: plat },
      });
      return { ok: true as const, status: row.status, redirectedTo: plat, platforms: [] };
    }
    return { ok: false as const, status: 400, error: "Недопустимая площадка для перехода" };
  }

  // Защита от перезаписи уже отправленного отзыва (и повторных вызовов LLM / Telegram)
  const already = async (saved: { status: string; rating: number | null }) => ({
    ok: true as const,
    alreadySubmitted: true as const,
    status: saved.status,
    rating: saved.rating,
    platforms:
      saved.status === "pending"
        ? []
        : getAllowedReviewPlatforms(await getReputationConfig(row.workspaceId)),
  });
  if (row.status !== "pending") return already(row);

  const ratingNum = Number(params.rating);
  if (!Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
    return { ok: false as const, status: 400, error: "Оценка должна быть целым числом от 1 до 5" };
  }

  const cfg = await getReputationConfig(row.workspaceId);

  if (ratingNum >= cfg.positiveMinRating) {
    const saved = await prisma.reputationRequest.updateMany({
      where: { id: row.id, status: "pending" },
      data: {
        status: "positive",
        rating: ratingNum,
        feedbackText: null,
        issueCategory: null,
        aiDraftReply: null,
        ratedAt: new Date(),
      },
    });
    if (!saved.count) {
      return already((await prisma.reputationRequest.findUnique({ where: { token } })) ?? row);
    }
    return {
      ok: true as const,
      status: "positive" as const,
      rating: ratingNum,
      platforms: getAllowedReviewPlatforms(cfg),
    };
  }

  const rawFeedback = cleanStr(params.feedbackText, 2000) || "";
  const maskedFeedback = maskCallPiiForLlm(rawFeedback);
  const evaluator = params.evaluator ?? evaluateNegativeFeedback;
  const feedback = {
    maskedFeedback,
    rating: ratingNum,
    brandName: cfg.brandName,
    branchName: row.branchName,
  };

  const fallback = fallbackAnalyzeNegativeFeedback(feedback);

  // Жалобу сохраняем до разбора: он идёт до 20 секунд, за это время клиент может нажать ещё раз
  const saved = await prisma.reputationRequest.updateMany({
    where: { id: row.id, status: "pending" },
    data: {
      status: "intercepted",
      rating: ratingNum,
      feedbackText: maskedFeedback || null,
      ...fallback,
      redirectedTo: null,
      ratedAt: new Date(),
    },
  });
  if (!saved.count) {
    return already((await prisma.reputationRequest.findUnique({ where: { token } })) ?? row);
  }

  // Повторное нажатие уведомление уже не отправит, поэтому сбой разбора не должен его отменить
  let analysis = fallback;
  try {
    analysis = await evaluator(feedback);
    await prisma.reputationRequest.updateMany({
      where: { id: row.id },
      data: { issueCategory: analysis.issueCategory, aiDraftReply: analysis.aiDraftReply },
    });
  } catch (error) {
    console.error("[reputation] разбор жалобы не сохранён", {
      id: row.id,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
  }

  await maybeSendReputationNegativeAlert({
    config: cfg,
    requestRow: {
      clientName: row.clientName,
      clientPhoneMasked: row.clientPhoneMasked,
      branchName: row.branchName,
      rating: ratingNum,
      issueCategory: analysis.issueCategory,
      feedbackText: maskedFeedback,
      aiDraftReply: analysis.aiDraftReply,
    },
    fetchImpl: params.telegramFetch,
  }).catch(() => {});

  return {
    ok: true as const,
    status: "intercepted" as const,
    rating: ratingNum,
    platforms: getAllowedReviewPlatforms(cfg),
  };
}

export async function createReputationRequestForActor(params: {
  actor: CrmActor;
  clientName?: string | null;
  phone?: string | null;
  branchName?: string | null;
  dealId?: string | null;
  sendWhatsApp?: boolean;
  demoNegative?: boolean;
  origin?: string | null;
  evaluator?: NegativeFeedbackEvaluatorFn;
  telegramFetch?: typeof fetch;
}) {
  const { actor } = params;
  if (actor.role !== "admin") {
    return {
      ok: false as const,
      status: 403,
      error: "Создавать запросы отзывов может только admin тенанта",
    };
  }

  const cfg = await getReputationConfig(actor.workspaceId);
  const token = generateReviewToken();
  const reviewUrl = buildPublicReviewUrl(token, params.origin);

  if (params.demoNegative) {
    const demoText =
      "Записалась на 14:00, но прождала в холле 25 минут без предупреждения от администратора. Хотелось бы больше уважения ко времени клиента.";
    const evaluator = params.evaluator ?? evaluateNegativeFeedback;
    const analysis = await evaluator({
      maskedFeedback: demoText,
      rating: 2,
      brandName: cfg.brandName,
      branchName: params.branchName || "Главный филиал",
    });

    const created = await prisma.reputationRequest.create({
      data: {
        workspaceId: actor.workspaceId,
        token,
        source: "demo",
        clientName: cleanStr(params.clientName, 120) || "Айнур (демо)",
        clientPhoneMasked: "***4821",
        branchName: cleanStr(params.branchName, 120) || "Главный филиал",
        channel: "link",
        deliveryStatus: "ready",
        status: "intercepted",
        rating: 2,
        feedbackText: demoText,
        issueCategory: analysis.issueCategory,
        aiDraftReply: analysis.aiDraftReply,
        ratedAt: new Date(),
      },
    });
    return { ok: true as const, request: created, reviewUrl };
  }

  const clientName = cleanStr(params.clientName, 120);
  const branchName = cleanStr(params.branchName, 120);
  const dealId = cleanStr(params.dealId, 100);
  const clientPhoneMasked = maskPhoneLast4(params.phone);

  let delivery = { channel: "link", deliveryStatus: "ready", deliveryError: null as string | null };
  if (params.sendWhatsApp && params.phone?.trim()) {
    const text = renderWhatsappInvite({
      template: cfg.whatsappTemplate,
      brandName: cfg.brandName,
      clientName,
      reviewUrl,
    });
    delivery = await sendReputationInviteViaWhatsApp({
      phone: params.phone,
      text,
      channel: cfg.whatsappChannel,
    });
  }

  const created = await prisma.reputationRequest.create({
    data: {
      workspaceId: actor.workspaceId,
      token,
      source: "manual",
      dealId,
      clientName,
      clientPhoneMasked,
      branchName,
      channel: delivery.channel,
      deliveryStatus: delivery.deliveryStatus,
      deliveryError: delivery.deliveryError,
      status: "pending",
    },
  });

  return { ok: true as const, request: created, reviewUrl };
}

export async function createReputationFromWebhook(params: {
  workspaceId: string;
  rawPayload: Record<string, unknown>;
  config: ReputationStoredConfig;
  origin?: string | null;
}) {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const p = params.rawPayload;

  const externalOrderId = cleanStr(p.externalOrderId ?? p.orderId ?? p.id, 160);
  const clientName = cleanStr(p.clientName ?? p.name, 120);
  const phone = cleanStr(p.phone ?? p.clientPhone, 40);
  const branchName = cleanStr(p.branchName ?? p.branch, 120);
  const dealId = cleanStr(p.dealId, 100);
  const sendWhatsApp = p.sendWhatsApp !== false;

  if (externalOrderId) {
    const existing = await prisma.reputationRequest.findFirst({
      where: { workspaceId, source: "webhook", externalOrderId },
      select: { id: true, token: true },
    });
    if (existing) {
      return {
        ok: true as const,
        duplicate: true,
        id: existing.id,
        reviewUrl: buildPublicReviewUrl(existing.token, params.origin),
      };
    }
  }

  const token = generateReviewToken();
  const reviewUrl = buildPublicReviewUrl(token, params.origin);
  const created = await reserveReputationRequest({
    workspaceId,
    token,
    source: "webhook",
    externalOrderId,
    dealId,
    clientName,
    clientPhoneMasked: maskPhoneLast4(phone),
    branchName,
  });
  if (!created) {
    const other = await prisma.reputationRequest.findFirst({
      where: { workspaceId, source: "webhook", externalOrderId },
      select: { id: true, token: true },
    });
    if (!other) throw new Error("Запрос отзыва уже создаётся");
    return {
      ok: true as const,
      duplicate: true,
      id: other.id,
      reviewUrl: buildPublicReviewUrl(other.token, params.origin),
    };
  }

  if (sendWhatsApp && phone) {
    const text = renderWhatsappInvite({
      template: params.config.whatsappTemplate,
      brandName: params.config.brandName,
      clientName: inviteGreetingName(clientName),
      reviewUrl,
    });
    const delivery = await sendReputationInviteViaWhatsApp({
      phone,
      text,
      channel: params.config.whatsappChannel,
    });
    await saveInviteDelivery(created.id, delivery);
  }

  return { ok: true as const, duplicate: false, id: created.id, reviewUrl };
}

/** Неблокирующий триггер: при закрытии сделки в «Успешно» создаёт запрос отзыва (если включено). */
export async function triggerReputationOnCrmDealWon(params: {
  workspaceId: string;
  dealId: string;
  clientName?: string | null;
  dealTitle?: string | null;
  phone?: string | null;
}): Promise<{ triggered: boolean; reason?: string }> {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const enabled = await isWorkspaceModuleEnabled(workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) return { triggered: false, reason: "module_disabled" };

  const cfg = await getReputationConfig(workspaceId);
  if (!cfg.autoSendOnCrmWon) return { triggered: false, reason: "auto_disabled" };

  const existing = await prisma.reputationRequest.findFirst({
    where: { workspaceId, source: "crm_won", externalOrderId: params.dealId },
    select: { id: true },
  });
  if (existing) return { triggered: false, reason: "duplicate" };

  const token = generateReviewToken();
  const reviewUrl = buildPublicReviewUrl(token);
  const created = await reserveReputationRequest({
    workspaceId,
    token,
    source: "crm_won",
    externalOrderId: params.dealId,
    dealId: params.dealId,
    // Название сделки вместо имени не сохраняем: страница отзыва обратилась бы по нему к клиенту
    clientName:
      params.clientName?.trim() === params.dealTitle?.trim() ? null : cleanStr(params.clientName, 120),
    clientPhoneMasked: maskPhoneLast4(params.phone),
  });
  if (!created) return { triggered: false, reason: "duplicate" };

  if (params.phone?.trim()) {
    const text = renderWhatsappInvite({
      template: cfg.whatsappTemplate,
      brandName: cfg.brandName,
      clientName: inviteGreetingName(params.clientName, params.dealTitle),
      reviewUrl,
    });
    const delivery = await sendReputationInviteViaWhatsApp({
      phone: params.phone,
      text,
      channel: cfg.whatsappChannel,
    });
    await saveInviteDelivery(created.id, delivery);
  }

  return { triggered: true };
}

export function buildReputationSummary(
  rows: Array<{
    status: string;
    rating: number | null;
    redirectedTo: string | null;
    issueCategory: string | null;
  }>
): ReputationSummary {
  let pending = 0;
  let positive = 0;
  let intercepted = 0;
  let resolved = 0;
  let redirectedClicks = 0;
  let ratingSum = 0;
  let ratingCount = 0;
  const catCounts = new Map<string, number>();

  for (const r of rows) {
    if (r.status === "pending") pending += 1;
    else if (r.status === "positive") positive += 1;
    else if (r.status === "intercepted") intercepted += 1;
    else if (r.status === "resolved") resolved += 1;

    if (r.redirectedTo) redirectedClicks += 1;
    if (typeof r.rating === "number" && r.rating >= 1 && r.rating <= 5) {
      ratingSum += r.rating;
      ratingCount += 1;
    }
    if (r.issueCategory && (r.status === "intercepted" || r.status === "resolved")) {
      catCounts.set(r.issueCategory, (catCounts.get(r.issueCategory) || 0) + 1);
    }
  }

  const topCategories = Array.from(catCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([category, count]) => ({ category, count }));

  return {
    total: rows.length,
    pending,
    positive,
    intercepted,
    resolved,
    redirectedClicks,
    avgRating: ratingCount > 0 ? Math.round((ratingSum / ratingCount) * 10) / 10 : null,
    topCategories,
  };
}

export async function listReputationRequestsForActor(
  actor: CrmActor,
  opts?: { status?: string | null }
) {
  const statusFilter =
    opts?.status && ["pending", "positive", "intercepted", "resolved"].includes(opts.status)
      ? opts.status
      : null;

  const allRows = await prisma.reputationRequest.findMany({
    where: { workspaceId: actor.workspaceId },
    orderBy: { createdAt: "desc" },
    take: MAX_LIST_ROWS,
  });

  const filtered = statusFilter ? allRows.filter((r) => r.status === statusFilter) : allRows;

  return {
    ok: true as const,
    requests: filtered,
    summary: buildReputationSummary(allRows),
    telegramBotConfigured: isTelegramBotConfiguredForCalls(),
  };
}

export async function resolveReputationRequestForActor(params: {
  actor: CrmActor;
  id: string;
  resolutionNote?: string | null;
}) {
  if (params.actor.role === "viewer") {
    return { ok: false as const, status: 403, error: "Недостаточно прав для закрытия обращения" };
  }
  const existing = await prisma.reputationRequest.findUnique({
    where: { id: params.id },
    select: { id: true, workspaceId: true },
  });
  if (!existing || existing.workspaceId !== params.actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Обращение не найдено" };
  }

  const updated = await prisma.reputationRequest.update({
    where: { id: existing.id },
    data: {
      status: "resolved",
      resolutionNote: cleanStr(params.resolutionNote, 600),
      resolvedAt: new Date(),
    },
  });
  return { ok: true as const, request: updated };
}

export async function deleteReputationRequestForActor(actor: CrmActor, id: string) {
  if (actor.role !== "admin") {
    return { ok: false as const, status: 403, error: "Удалять записи может только admin тенанта" };
  }
  const existing = await prisma.reputationRequest.findUnique({
    where: { id },
    select: { id: true, workspaceId: true },
  });
  if (!existing || existing.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Запись не найдена" };
  }
  await prisma.reputationRequest.delete({ where: { id: existing.id } });
  return { ok: true as const };
}

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[\s\t\r]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function exportReputationCsvForActor(
  actor: CrmActor
): Promise<{ ok: true; csv: string } | { ok: false; status: number; error: string }> {
  const list = await listReputationRequestsForActor(actor);
  const header = [
    "id",
    "created_at",
    "source",
    "status",
    "rating",
    "client_name",
    "phone_masked",
    "branch_name",
    "issue_category",
    "redirected_to",
    "feedback_text",
    "ai_draft_reply",
    "resolution_note",
  ].join(",");

  const rows = list.requests.map((r) =>
    [
      r.id,
      r.createdAt.toISOString(),
      r.source,
      r.status,
      r.rating ?? "",
      r.clientName || "",
      r.clientPhoneMasked || "",
      r.branchName || "",
      r.issueCategory || "",
      r.redirectedTo || "",
      r.feedbackText || "",
      r.aiDraftReply || "",
      r.resolutionNote || "",
    ]
      .map(sanitizeCsvCell)
      .join(",")
  );

  return { ok: true, csv: `\uFEFF${[header, ...rows].join("\r\n")}` };
}
