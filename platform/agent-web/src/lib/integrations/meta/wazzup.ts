import crypto from "crypto";
import { claimDurableEvent } from "@/lib/inbound-store";
import type { MetaReferralAttribution } from "@/lib/integrations/meta/cool-traffic-client";

const PLACEHOLDER_RE =
  /^(change-me|your-|xxx|todo|placeholder|replace|insert|<|\{)/i;

const WAZZUP_API_BASE = "https://api.wazzup24.com/v3";

export type WazzupChatType =
  | "whatsapp"
  | "wapi"
  | "instagram"
  | "telegram"
  | "viber";

export type WazzupEnvKey =
  | "WAZZUP_API_KEY"
  | "WAZZUP_CHANNEL_ID"
  | "WAZZUP_WEBHOOK_SECRET";

export type WazzupFieldStatus = {
  key: WazzupEnvKey;
  label: string;
  required: boolean;
  configured: boolean;
  preview: string | null;
};

export type WazzupConnectionStatus = {
  ready: boolean;
  missing: string[];
  webhookUrl: string;
  fields: WazzupFieldStatus[];
};

export type WazzupPlatformMeta = {
  chatType: WazzupChatType;
  channelId: string;
  avatarUri?: string | null;
  /** Заявка CRM, к которой относится чат */
  leadId?: string;
};

function readEnv(key: string): string {
  return (process.env[key] ?? "").trim();
}

function isPlaceholder(value: string): boolean {
  if (!value) return true;
  return PLACEHOLDER_RE.test(value);
}

function maskSecret(value: string): string | null {
  if (!value || isPlaceholder(value)) return null;
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function getWazzupConfig() {
  return {
    apiKey: readEnv("WAZZUP_API_KEY"),
    channelId: readEnv("WAZZUP_CHANNEL_ID"),
    webhookSecret: readEnv("WAZZUP_WEBHOOK_SECRET"),
  };
}

export function getWazzupWebhookUrl(): string {
  const base = (
    process.env.AGENT_PUBLIC_URL ||
    process.env.CRM_WEBAPP_URL ||
    "http://localhost:3003"
  )
    .trim()
    .replace(/\/$/, "")
    .replace(/\/admin$/, "");
  return `${base}/api/webhooks/wazzup`;
}

export function areWazzupCredentialsConfigured(): boolean {
  const cfg = getWazzupConfig();
  return (
    !isPlaceholder(cfg.apiKey) &&
    !isPlaceholder(cfg.channelId) &&
    !isPlaceholder(cfg.webhookSecret)
  );
}

export function getWazzupConnectionStatus(): WazzupConnectionStatus {
  const cfg = getWazzupConfig();
  const fields: WazzupFieldStatus[] = [
    {
      key: "WAZZUP_API_KEY",
      label: "Wazzup API Key",
      required: true,
      configured: !isPlaceholder(cfg.apiKey),
      preview: maskSecret(cfg.apiKey),
    },
    {
      key: "WAZZUP_CHANNEL_ID",
      label: "Wazzup Channel ID",
      required: true,
      configured: !isPlaceholder(cfg.channelId),
      preview: maskSecret(cfg.channelId),
    },
    {
      key: "WAZZUP_WEBHOOK_SECRET",
      label: "Webhook secret",
      required: true,
      configured: !isPlaceholder(cfg.webhookSecret),
      preview: maskSecret(cfg.webhookSecret),
    },
  ];
  const missing = fields.filter((f) => f.required && !f.configured).map((f) => f.key);
  return {
    ready: missing.length === 0,
    missing,
    webhookUrl: getWazzupWebhookUrl(),
    fields,
  };
}

function secretsEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  try {
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/** Shared-secret check (query ?secret= or Bearer). Fail-closed without secret. */
export function verifyWazzupWebhookSecret(request: Request): boolean {
  const expected = getWazzupConfig().webhookSecret;
  if (isPlaceholder(expected)) return false;

  const url = new URL(request.url);
  const querySecret = url.searchParams.get("secret");
  if (querySecret && secretsEqual(querySecret, expected)) return true;

  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    const token = auth.slice(7).trim();
    if (token && secretsEqual(token, expected)) return true;
  }
  return false;
}

/**
 * Map Wazzup chat → agent userId (digits ≤20).
 * Prefix 8 avoids collisions with Telegram / IG / WA namespaces.
 */
export function wazzupChatToAgentUserId(chatType: string, chatId: string): string {
  const digest = crypto
    .createHash("sha256")
    .update(`wazzup:${chatType.trim()}:${chatId.trim()}`)
    .digest("hex");
  const numeric = BigInt(`0x${digest.slice(0, 15)}`)
    .toString()
    .replace(/\D/g, "")
    .slice(0, 18);
  return `8${numeric}`.slice(0, 20);
}

export function claimWazzupMessageId(messageId: string | undefined | null): boolean {
  if (!messageId) return true;
  return claimDurableEvent("wazzup", messageId);
}

const ALLOWED_CHAT_TYPES = new Set<string>([
  "whatsapp",
  "wapi",
  "instagram",
  "telegram",
  "viber",
]);

function normalizeChatType(value: unknown): WazzupChatType | null {
  if (typeof value !== "string") return null;
  const t = value.trim().toLowerCase();
  if (!ALLOWED_CHAT_TYPES.has(t)) return null;
  return t as WazzupChatType;
}

function messageToText(msg: {
  type?: string;
  text?: string;
  contentUri?: string;
}): string | null {
  const type = (msg.type || "text").toLowerCase();
  const text = msg.text?.trim() || "";
  if (type === "text") return text || null;
  if (type === "image") return text ? `[фото] ${text}` : "[фото]";
  if (type === "audio") return text ? `[аудио] ${text}` : "[аудио]";
  if (type === "video") return text ? `[видео] ${text}` : "[видео]";
  if (type === "document") return text ? `[файл] ${text}` : "[файл]";
  if (type === "vcard") return "[контакт]";
  if (type === "geo") return text ? `[геолокация] ${text}` : "[геолокация]";
  if (type === "missing_call") return "[пропущенный звонок]";
  if (type === "wapi_template") return text || "[шаблон WABA]";
  if (msg.contentUri) return text || `[вложение]`;
  if (type === "unsupported" || type === "unknown") {
    return text || "[неподдерживаемое сообщение]";
  }
  return text || `[сообщение: ${type}]`;
}

function displayNameFromContact(contact: {
  name?: string;
  username?: string;
  phone?: string;
} | null | undefined): string | null {
  if (!contact) return null;
  const name = contact.name?.trim();
  if (name) return name;
  const username = contact.username?.trim();
  if (username) return username.startsWith("@") ? username : `@${username}`;
  const phone = contact.phone?.trim();
  if (phone) return phone;
  return null;
}

export type WazzupInboundMessage = {
  messageId?: string;
  channelId: string;
  chatType: WazzupChatType;
  chatId: string;
  text: string;
  displayName: string | null;
  /** Always keep structured contact fields for CRM (even when displayName is a person name). */
  contactPhone: string | null;
  contactUsername: string | null;
  avatarUri: string | null;
  /** Public CDN url for audio/image when Wazzup provides contentUri. */
  contentUri?: string | null;
  contentType?: string | null;
  /** Атрибуция рекламы Click-to-WhatsApp / IG, если провайдер прислал referral. */
  referral?: MetaReferralAttribution;
};

function pickStr(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return undefined;
}

/**
 * Извлекает атрибуцию Click-to-WhatsApp / Meta Ads из входящего сообщения Wazzup.
 * Проверяет возможные контейнеры referral / ad / meta / utm.
 */
export function parseWazzupReferral(raw: unknown): MetaReferralAttribution | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const msg = raw as Record<string, unknown>;
  const candidates: Array<Record<string, unknown>> = [];
  for (const key of ["referral", "ad", "meta", "utm"]) {
    const nested = msg[key];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      candidates.push(nested as Record<string, unknown>);
    }
  }
  // Иногда провайдеры кладут ctwa_clid/ad_id прямо в корень сообщения.
  candidates.push(msg);

  let ctwaClid: string | undefined;
  let adId: string | undefined;
  let campaignId: string | undefined;
  let sourceId: string | undefined;
  let sourceType: string | undefined;
  let sourceUrl: string | undefined;
  let headline: string | undefined;
  let ref: string | undefined;
  let rawReferral: Record<string, unknown> | undefined;

  for (const c of candidates) {
    const foundCtwa = pickStr(c, ["ctwa_clid", "ctwaClid"]);
    const foundAd = pickStr(c, ["ad_id", "adId", "source_id", "sourceId"]);
    const foundCampaign = pickStr(c, ["campaign_id", "campaignId", "utm_campaign"]);
    const foundSourceId = pickStr(c, ["source_id", "sourceId"]);
    const foundSourceType = pickStr(c, ["source_type", "sourceType"]);
    const foundSourceUrl = pickStr(c, ["source_url", "sourceUrl"]);
    const foundHeadline = pickStr(c, ["headline"]);
    const foundRef = pickStr(c, ["ref"]);

    if (
      !rawReferral &&
      c !== msg &&
      (foundCtwa || foundAd || foundCampaign || foundSourceUrl || foundHeadline || foundRef)
    ) {
      rawReferral = c;
    }

    ctwaClid ||= foundCtwa;
    adId ||= foundAd;
    campaignId ||= foundCampaign;
    sourceId ||= foundSourceId;
    sourceType ||= foundSourceType;
    sourceUrl ||= foundSourceUrl;
    headline ||= foundHeadline;
    ref ||= foundRef;
  }

  if (!ctwaClid && !adId && !campaignId && !sourceUrl && !headline && !ref) {
    return undefined;
  }

  return {
    ctwaClid,
    adId,
    campaignId,
    sourceId,
    sourceType,
    sourceUrl,
    headline,
    ref,
    rawReferral: rawReferral ?? {
      ...(ctwaClid ? { ctwa_clid: ctwaClid } : {}),
      ...(adId ? { ad_id: adId } : {}),
      ...(campaignId ? { campaign_id: campaignId } : {}),
      ...(sourceUrl ? { source_url: sourceUrl } : {}),
      ...(headline ? { headline } : {}),
      ...(ref ? { ref } : {}),
    },
  };
}

export function extractInboundWazzupMessages(payload: unknown): WazzupInboundMessage[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as { messages?: unknown[]; test?: unknown };
  if (!Array.isArray(root.messages)) return [];

  const cfg = getWazzupConfig();
  const out: WazzupInboundMessage[] = [];

  for (const raw of root.messages) {
    if (!raw || typeof raw !== "object") continue;
    const msg = raw as {
      messageId?: string;
      channelId?: string;
      chatType?: string;
      chatId?: string;
      status?: string;
      type?: string;
      text?: string;
      contentUri?: string;
      isEcho?: boolean;
      isDeleted?: boolean;
      contact?: { name?: string; username?: string; phone?: string; avatarUri?: string };
    };

    if (msg.isEcho === true) continue;
    if (msg.isDeleted === true) continue;
    // Delivery receipts (sent/delivered/read/error) share the same webhook.
    if (msg.status !== "inbound") continue;
    // System notices are not customer messages.
    if ((msg.type || "").toLowerCase() === "system") continue;

    const chatType = normalizeChatType(msg.chatType);
    const chatId = msg.chatId?.trim();
    const channelId = msg.channelId?.trim();
    if (!chatType || !chatId || !channelId) continue;

    if (
      cfg.channelId &&
      !isPlaceholder(cfg.channelId) &&
      channelId !== cfg.channelId
    ) {
      continue;
    }

    const text = messageToText(msg)?.trim();
    if (!text) continue;

    const type = (msg.type || "text").toLowerCase();
    const contentUri = msg.contentUri?.trim() || null;
    const contentType =
      type === "audio"
        ? "audio/mpeg"
        : type === "image"
          ? "image/jpeg"
          : null;

    const contactUsername = msg.contact?.username?.trim().replace(/^@/, "") || null;
    const contactPhone = msg.contact?.phone?.trim() || null;
    const referral = parseWazzupReferral(raw);
    out.push({
      messageId: msg.messageId?.trim(),
      channelId,
      chatType,
      chatId,
      text: text.slice(0, 4000),
      displayName: displayNameFromContact(msg.contact),
      contactPhone,
      contactUsername,
      avatarUri: msg.contact?.avatarUri?.trim() || null,
      contentUri,
      contentType,
      ...(referral ? { referral } : {}),
    });
  }

  return out;
}

export async function sendWazzupTextMessage(params: {
  channelId: string;
  chatType: WazzupChatType | string;
  chatId: string;
  text: string;
  crmMessageId?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const cfg = getWazzupConfig();
  if (isPlaceholder(cfg.apiKey)) {
    return { ok: false, error: "WAZZUP_API_KEY не настроен" };
  }

  const text = params.text.trim().slice(0, 4096);
  const chatId = params.chatId.trim();
  const channelId = params.channelId.trim();
  const chatType = normalizeChatType(params.chatType);
  if (!text) return { ok: false, error: "Пустое сообщение" };
  if (!chatId || !channelId || !chatType) {
    return { ok: false, error: "Некорректные параметры Wazzup (channel/chat)" };
  }

  try {
    const body: Record<string, unknown> = {
      channelId,
      chatType,
      chatId,
      text,
    };
    if (params.crmMessageId?.trim()) {
      body.crmMessageId = params.crmMessageId.trim();
    }

    const res = await fetch(`${WAZZUP_API_BASE}/message`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      description?: string;
      message?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        error:
          data.description ||
          data.error ||
          data.message ||
          `Wazzup HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (error) {
    console.error("[wazzup] send failed", error);
    return { ok: false, error: "Не удалось отправить в Wazzup" };
  }
}

export async function registerWazzupWebhooks(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  const cfg = getWazzupConfig();
  if (isPlaceholder(cfg.apiKey)) {
    return { ok: false, error: "WAZZUP_API_KEY не настроен" };
  }

  const webhooksUri = getWazzupWebhookUrl();
  const secret = cfg.webhookSecret;
  const uri =
    !isPlaceholder(secret) && !webhooksUri.includes("?")
      ? `${webhooksUri}?secret=${encodeURIComponent(secret)}`
      : webhooksUri;

  try {
    const res = await fetch(`${WAZZUP_API_BASE}/webhooks`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        webhooksUri: uri.slice(0, 200),
        subscriptions: {
          messagesAndStatuses: true,
          contactsAndDealsCreation: false,
          channelsUpdates: false,
          templateStatus: false,
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      description?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        error: data.description || data.error || `Wazzup HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (error) {
    console.error("[wazzup] register webhooks failed", error);
    return { ok: false, error: "Не удалось подписать webhook Wazzup" };
  }
}

export function parseWazzupPlatformMeta(value: unknown): WazzupPlatformMeta | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const chatType = normalizeChatType(row.chatType);
  const channelId = typeof row.channelId === "string" ? row.channelId.trim() : "";
  if (!chatType || !channelId) return null;
  const avatarUri =
    typeof row.avatarUri === "string" && row.avatarUri.trim()
      ? row.avatarUri.trim()
      : null;
  return { chatType, channelId, avatarUri };
}
