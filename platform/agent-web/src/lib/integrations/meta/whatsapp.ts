import crypto from "crypto";
import {
  getCachedWhatsAppCreds,
  mergeCredValue,
} from "@/lib/integrations/meta/meta-channel-creds";
import type { MetaReferralAttribution } from "@/lib/integrations/meta/cool-traffic-client";
import { fetchMetaGraph } from "@/lib/integrations/meta/meta-graph-fetch";
import { fetchPublicHttps } from "@/lib/safe-remote-url";
import { claimDurableEvent } from "@/lib/inbound-store";

const PLACEHOLDER_RE =
  /^(change-me|your-|xxx|todo|placeholder|replace|insert|<|\{)/i;

export type WhatsAppEnvKey =
  | "WHATSAPP_ENABLED"
  | "WHATSAPP_APP_SECRET"
  | "WHATSAPP_ACCESS_TOKEN"
  | "WHATSAPP_PHONE_NUMBER_ID"
  | "WHATSAPP_BUSINESS_ACCOUNT_ID"
  | "WHATSAPP_VERIFY_TOKEN"
  | "WHATSAPP_API_VERSION";

export type WhatsAppFieldStatus = {
  key: WhatsAppEnvKey;
  label: string;
  required: boolean;
  configured: boolean;
  preview: string | null;
};

export type WhatsAppConnectionStatus = {
  enabled: boolean;
  ready: boolean;
  missing: string[];
  webhookUrl: string;
  apiVersion: string;
  fields: WhatsAppFieldStatus[];
};

function readEnv(key: string): string {
  return (process.env[key] ?? "").trim();
}

function isPlaceholder(value: string): boolean {
  if (!value) return true;
  return PLACEHOLDER_RE.test(value);
}

function maskSecret(value: string, opts?: { revealEnds?: boolean }): string | null {
  if (!value || isPlaceholder(value)) return null;
  if (!opts?.revealEnds) return "••••••••";
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function getWhatsAppApiVersion(): string {
  return getWhatsAppConfig().apiVersion;
}

export function isWhatsAppEnabledFlag(): boolean {
  return readEnv("WHATSAPP_ENABLED").toLowerCase() === "true";
}

export function getWhatsAppConfig() {
  const db = getCachedWhatsAppCreds();
  const apiVersionRaw =
    mergeCredValue(db.apiVersion, readEnv("WHATSAPP_API_VERSION")) || "v21.0";
  const apiVersion = apiVersionRaw.startsWith("v") ? apiVersionRaw : `v${apiVersionRaw}`;
  return {
    enabled: isWhatsAppEnabledFlag(),
    appSecret: mergeCredValue(db.appSecret, readEnv("WHATSAPP_APP_SECRET")),
    accessToken: mergeCredValue(db.accessToken, readEnv("WHATSAPP_ACCESS_TOKEN")),
    phoneNumberId: mergeCredValue(
      db.phoneNumberId,
      readEnv("WHATSAPP_PHONE_NUMBER_ID")
    ),
    businessAccountId: mergeCredValue(
      db.businessAccountId,
      readEnv("WHATSAPP_BUSINESS_ACCOUNT_ID")
    ),
    verifyToken: mergeCredValue(db.verifyToken, readEnv("WHATSAPP_VERIFY_TOKEN")),
    apiVersion,
  };
}

/** Full current values for admin console form prefill (auth-gated by route). */
export function getWhatsAppAdminValues() {
  const cfg = getWhatsAppConfig();
  const pick = (v: string) => (isPlaceholder(v) ? "" : v);
  return {
    appSecret: "",
    accessToken: "",
    phoneNumberId: pick(cfg.phoneNumberId),
    businessAccountId: pick(cfg.businessAccountId),
    verifyToken: "",
    apiVersion: pick(cfg.apiVersion) || "v21.0",
  };
}

export function getWhatsAppWebhookUrl(): string {
  const base = (
    process.env.AGENT_PUBLIC_URL ||
    process.env.CRM_WEBAPP_URL ||
    "http://localhost:3003"
  )
    .trim()
    .replace(/\/$/, "")
    .replace(/\/admin$/, "");
  return `${base}/api/webhooks/whatsapp`;
}

/** True when Cloud API credentials in .env are filled (channel toggle lives in AgentSettings). */
export function areWhatsAppCredentialsConfigured(): boolean {
  const cfg = getWhatsAppConfig();
  return (
    !isPlaceholder(cfg.appSecret) &&
    !isPlaceholder(cfg.accessToken) &&
    !isPlaceholder(cfg.phoneNumberId) &&
    !isPlaceholder(cfg.businessAccountId) &&
    !isPlaceholder(cfg.verifyToken)
  );
}

export function getWhatsAppConnectionStatus(): WhatsAppConnectionStatus {
  const cfg = getWhatsAppConfig();

  const fields: WhatsAppFieldStatus[] = [
    {
      key: "WHATSAPP_APP_SECRET",
      label: "Meta App Secret",
      required: true,
      configured: !isPlaceholder(cfg.appSecret),
      preview: maskSecret(cfg.appSecret),
    },
    {
      key: "WHATSAPP_ACCESS_TOKEN",
      label: "WhatsApp Access Token",
      required: true,
      configured: !isPlaceholder(cfg.accessToken),
      preview: maskSecret(cfg.accessToken),
    },
    {
      key: "WHATSAPP_PHONE_NUMBER_ID",
      label: "Phone Number ID",
      required: true,
      configured: !isPlaceholder(cfg.phoneNumberId),
      preview: maskSecret(cfg.phoneNumberId, { revealEnds: true }),
    },
    {
      key: "WHATSAPP_BUSINESS_ACCOUNT_ID",
      label: "WABA ID (WhatsApp Business Account)",
      required: true,
      configured: !isPlaceholder(cfg.businessAccountId),
      preview: maskSecret(cfg.businessAccountId, { revealEnds: true }),
    },
    {
      key: "WHATSAPP_VERIFY_TOKEN",
      label: "Webhook Verify Token",
      required: true,
      configured: !isPlaceholder(cfg.verifyToken),
      preview: maskSecret(cfg.verifyToken),
    },
    {
      key: "WHATSAPP_API_VERSION",
      label: "Graph API version",
      required: false,
      configured: true,
      preview: cfg.apiVersion,
    },
  ];

  const missing = fields.filter((f) => f.required && !f.configured).map((f) => f.key);
  const credentialsReady = missing.length === 0;

  return {
    enabled: cfg.enabled,
    ready: credentialsReady,
    missing,
    webhookUrl: getWhatsAppWebhookUrl(),
    apiVersion: cfg.apiVersion,
    fields,
  };
}

/** Генерирует криптостойкий Verify Token для проверки вебхука WhatsApp в Meta. */
export function generateWhatsAppVerifyToken(): string {
  return `maydi_wa_${crypto.randomBytes(20).toString("hex")}`;
}

export type WhatsAppConnectionTestResult =
  | {
      ok: true;
      phoneNumberId: string;
      displayPhoneNumber?: string;
      verifiedName?: string;
      qualityRating?: string;
      status?: string;
      apiVersion: string;
    }
  | { ok: false; error: string };

/** Проверяет доступность номера WhatsApp Cloud API с текущим токеном. */
export async function testWhatsAppConnection(): Promise<WhatsAppConnectionTestResult> {
  const cfg = getWhatsAppConfig();
  if (isPlaceholder(cfg.accessToken) || isPlaceholder(cfg.phoneNumberId)) {
    return {
      ok: false,
      error: "Сначала заполните WhatsApp Access Token и Phone Number ID",
    };
  }
  if (!/^\d{5,30}$/.test(cfg.phoneNumberId)) {
    return {
      ok: false,
      error: "Некорректный формат Phone Number ID (ожидаются только цифры)",
    };
  }

  const url = `https://graph.facebook.com/${cfg.apiVersion}/${encodeURIComponent(cfg.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating,status`;
  try {
    const res = await fetchMetaGraph(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
      },
      timeoutMs: 12_000,
    });
    const data = (await res.json().catch(() => ({}))) as {
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
      status?: string;
      error?: { message?: string; code?: number };
    };
    if (!res.ok) {
      const code = data?.error?.code ? ` (#${data.error.code})` : "";
      const rawMsg =
        data?.error?.message || `Ошибка Meta Graph API (HTTP ${res.status})`;
      const safeMsg = rawMsg.replaceAll(cfg.accessToken, "***");
      return { ok: false, error: `${safeMsg}${code}` };
    }
    return {
      ok: true,
      phoneNumberId: cfg.phoneNumberId,
      displayPhoneNumber: data.display_phone_number,
      verifiedName: data.verified_name,
      qualityRating: data.quality_rating,
      status: data.status,
      apiVersion: cfg.apiVersion,
    };
  } catch (err) {
    const rawMsg =
      err instanceof Error ? err.message : "Сетевая ошибка при обращении к Meta Graph API";
    const safeMsg = rawMsg.replaceAll(cfg.accessToken, "***");
    return { ok: false, error: safeMsg };
  }
}

export function verifyWhatsAppWebhookToken(mode: string | null, token: string | null): boolean {
  if (mode !== "subscribe" || !token) return false;
  const expected = getWhatsAppConfig().verifyToken;
  if (isPlaceholder(expected)) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyWhatsAppSignature(rawBody: string, signatureHeader: string | null): boolean {
  const secret = getWhatsAppConfig().appSecret;
  if (isPlaceholder(secret) || !signatureHeader?.startsWith("sha256=")) return false;

  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const provided = signatureHeader.slice("sha256=".length);
  try {
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(provided, "hex");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Map WhatsApp wa_id / phone → agent userId (digits, ≤20).
 * Prefix 6 avoids collisions with Telegram / Instagram namespaces.
 */
export function whatsappSenderToAgentUserId(senderId: string): string {
  const digits = senderId.replace(/\D/g, "");
  // E.164 ≤ 15 digits → "6" + phone fits agent ≤20 without truncation.
  if (/^\d{1,19}$/.test(digits)) {
    return `6${digits}`;
  }
  const digest = crypto.createHash("sha256").update(`wa:${senderId.trim()}`).digest("hex");
  const numeric = BigInt(`0x${digest.slice(0, 15)}`).toString().replace(/\D/g, "").slice(0, 18);
  return `6${numeric}`.slice(0, 20);
}

/** Returns true once per WhatsApp message id (Cloud API retries). Survives a restart. */
export function claimWhatsAppMessageId(messageId: string | undefined | null): boolean {
  if (!messageId) return true;
  return claimDurableEvent("whatsapp", messageId);
}

export async function sendWhatsAppTextMessage(params: {
  to: string;
  text: string;
}): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }> {
  const cfg = getWhatsAppConfig();
  if (isPlaceholder(cfg.accessToken) || isPlaceholder(cfg.phoneNumberId)) {
    return { ok: false, error: "WhatsApp токен / Phone Number ID не настроены" };
  }

  const text = params.text.trim().slice(0, 4096);
  const to = params.to.replace(/\D/g, "");
  if (!text) return { ok: false, error: "Пустое сообщение" };
  if (!to) return { ok: false, error: "Пустой получатель" };

  const url = `https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}/messages`;

  try {
    const res = await fetchMetaGraph(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.accessToken}`,
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { preview_url: false, body: text },
      }),
      timeoutMs: 20_000,
    });
    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    };
    if (!res.ok) {
      // 131047 = outside the 24h customer-care window (need template message).
      if (data.error?.code === 131047) {
        return {
          ok: false,
          error:
            "Вне окна 24ч WhatsApp: свободный текст нельзя — нужен approved template",
        };
      }
      return {
        ok: false,
        error: data.error?.message || `Graph API ${res.status}`,
      };
    }
    const messageId = data.messages?.[0]?.id?.trim() || undefined;
    return { ok: true, messageId };
  } catch (error) {
    console.error("[whatsapp] send failed", error);
    return { ok: false, error: "Не удалось отправить в WhatsApp" };
  }
}

export const UNSUPPORTED_VIDEO_REPLY =
  "Спасибо! Я вижу, что вы отправили видео. К сожалению, я не могу просматривать видео — напишите вопрос текстом, и я с радостью помогу.";

const MAX_WA_ATTACHMENT_BYTES = 3.5 * 1024 * 1024;
/** Voice notes for Whisper — larger than vision-attachment limit. */
export const MAX_WA_AUDIO_BYTES = 20 * 1024 * 1024;

/** Download WhatsApp Cloud API media by id (image / audio / doc / sticker). */
export async function downloadWhatsAppMedia(params: {
  mediaId: string;
  maxBytes?: number;
  fallbackName?: string;
}): Promise<{
  name: string;
  mimeType: string;
  dataBase64: string;
  sourceRef: string;
  source: "whatsapp";
} | null> {
  const mediaId = params.mediaId.trim();
  if (!mediaId) return null;
  const cfg = getWhatsAppConfig();
  if (isPlaceholder(cfg.accessToken)) return null;
  const maxBytes = params.maxBytes ?? MAX_WA_ATTACHMENT_BYTES;

  try {
    const metaRes = await fetchMetaGraph(
      `https://graph.facebook.com/${cfg.apiVersion}/${encodeURIComponent(mediaId)}`,
      {
        headers: { Authorization: `Bearer ${cfg.accessToken}` },
        timeoutMs: 15_000,
      }
    );
    const meta = (await metaRes.json().catch(() => ({}))) as {
      url?: string;
      mime_type?: string;
      error?: { message?: string };
    };
    if (!metaRes.ok || !meta.url) {
      console.error("[whatsapp] media lookup failed", meta.error?.message || metaRes.status);
      return null;
    }

    const fileRes = await fetchPublicHttps(meta.url, {
      headers: { Authorization: `Bearer ${cfg.accessToken}` },
      signal: AbortSignal.timeout(25_000),
    });
    if (!fileRes || !fileRes.ok) return null;
    const ab = await fileRes.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > maxBytes) return null;

    const mimeType =
      (meta.mime_type || fileRes.headers.get("content-type") || "application/octet-stream")
        .split(";")[0]
        .trim()
        .toLowerCase() || "application/octet-stream";
    const ext =
      mimeType === "application/pdf"
        ? "pdf"
        : mimeType === "image/png"
          ? "png"
          : mimeType === "image/webp"
            ? "webp"
            : mimeType.startsWith("image/")
              ? "jpg"
              : mimeType.startsWith("audio/")
                ? "ogg"
                : "bin";
    const name = (params.fallbackName || `whatsapp-${mediaId.slice(-8)}.${ext}`).slice(0, 180);

    return {
      name,
      mimeType: mimeType === "image/jpg" ? "image/jpeg" : mimeType,
      dataBase64: Buffer.from(ab).toString("base64"),
      sourceRef: mediaId,
      source: "whatsapp",
    };
  } catch (error) {
    console.error("[whatsapp] media download failed", error);
    return null;
  }
}

type WaReferral = {
  source_url?: string;
  source_id?: string;
  source_type?: string;
  headline?: string;
  body?: string;
  media_type?: string;
  image_url?: string;
  video_url?: string;
  thumbnail_url?: string;
  ctwa_clid?: string;
};

type WaMessage = {
  from?: string;
  id?: string;
  type?: string;
  timestamp?: string;
  referral?: WaReferral;
  text?: { body?: string };
  context?: { from?: string; id?: string };
  image?: { id?: string; mime_type?: string; caption?: string; sha256?: string };
  video?: { id?: string; mime_type?: string; caption?: string };
  document?: {
    id?: string;
    mime_type?: string;
    caption?: string;
    filename?: string;
  };
  audio?: { id?: string; mime_type?: string; voice?: boolean };
  sticker?: { id?: string; mime_type?: string; animated?: boolean };
  location?: { name?: string; address?: string; latitude?: number; longitude?: number };
  contacts?: Array<{
    name?: { formatted_name?: string };
    phones?: Array<{ phone?: string }>;
  }>;
  button?: { text?: string; payload?: string };
  interactive?: {
    type?: string;
    button_reply?: { title?: string };
    list_reply?: { title?: string; description?: string };
  };
  reaction?: { emoji?: string; message_id?: string };
};

type WaContact = {
  wa_id?: string;
  profile?: { name?: string };
};

type WaChangeValue = {
  messaging_product?: string;
  metadata?: { phone_number_id?: string };
  contacts?: WaContact[];
  messages?: WaMessage[];
};

export type WhatsAppInboundMedia = {
  kind: "image" | "audio" | "video" | "document" | "sticker";
  mediaId: string;
  mimeType?: string;
  filename?: string;
  caption?: string;
  voice?: boolean;
  animated?: boolean;
};

export type WhatsAppInboundEvent = {
  from: string;
  text: string;
  messageId?: string;
  timestamp?: string;
  displayName?: string;
  media?: WhatsAppInboundMedia;
  /** User replied to a prior WA message (Cloud API context.id). */
  replyToMid?: string;
  /** Plain video / video document — agent cannot watch. */
  hasUnsupportedVideo: boolean;
  /** Метаданные рекламного перехода (Click-to-WhatsApp). */
  referral?: MetaReferralAttribution;
};

function parseWhatsAppReferral(raw: unknown): MetaReferralAttribution | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const ref = raw as Record<string, unknown>;
  const str = (key: string): string | undefined =>
    typeof ref[key] === "string" && ref[key].trim() ? ref[key].trim() : undefined;

  const ctwaClid = str("ctwa_clid");
  const sourceId = str("source_id");
  const sourceType = str("source_type");
  const sourceUrl = str("source_url");
  const headline = str("headline");
  const adId = str("ad_id") || (sourceType === "ad" ? sourceId : undefined);
  const campaignId = str("campaign_id");

  if (!ctwaClid && !sourceId && !sourceType && !sourceUrl && !headline && !adId) {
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
    rawReferral: ref,
  };
}

function parseInboundMedia(message: WaMessage): {
  text: string | null;
  media?: WhatsAppInboundMedia;
  hasUnsupportedVideo: boolean;
} {
  const type = (message.type || "text").toLowerCase();

  if (type === "text") {
    return { text: message.text?.body?.trim() || null, hasUnsupportedVideo: false };
  }

  if (type === "image") {
    const caption = message.image?.caption?.trim() || "";
    const mediaId = message.image?.id?.trim();
    return {
      text: caption || "[фото]",
      media: mediaId
        ? {
            kind: "image",
            mediaId,
            mimeType: message.image?.mime_type?.trim(),
            caption: caption || undefined,
          }
        : undefined,
      hasUnsupportedVideo: false,
    };
  }

  if (type === "video") {
    const caption = message.video?.caption?.trim() || "";
    return {
      text: caption
        ? `${caption}\n[видео — не могу просмотреть]`
        : "[видео]",
      hasUnsupportedVideo: true,
    };
  }

  if (type === "audio") {
    const mediaId = message.audio?.id?.trim();
    const voice = Boolean(message.audio?.voice);
    return {
      text: voice ? "[голосовое]" : "[аудио]",
      media: mediaId
        ? {
            kind: "audio",
            mediaId,
            mimeType: message.audio?.mime_type?.trim() || "audio/ogg",
            voice,
          }
        : undefined,
      hasUnsupportedVideo: false,
    };
  }

  if (type === "document") {
    const name = message.document?.filename?.trim() || "file";
    const caption = message.document?.caption?.trim() || "";
    const mime = (message.document?.mime_type || "").toLowerCase();
    const mediaId = message.document?.id?.trim();
    if (mime.startsWith("video/")) {
      return {
        text: caption
          ? `${caption}\n[видео — не могу просмотреть]`
          : `[видео: ${name}]`,
        hasUnsupportedVideo: true,
      };
    }
    const label = caption ? `${caption}\n[файл: ${name}]` : `[файл: ${name}]`;
    return {
      text: label,
      media: mediaId
        ? {
            kind: "document",
            mediaId,
            mimeType: mime || undefined,
            filename: name,
            caption: caption || undefined,
          }
        : undefined,
      hasUnsupportedVideo: false,
    };
  }

  if (type === "sticker") {
    const mediaId = message.sticker?.id?.trim();
    const animated = Boolean(message.sticker?.animated);
    return {
      text: "[стикер]",
      media: mediaId
        ? {
            kind: "sticker",
            mediaId,
            mimeType: message.sticker?.mime_type?.trim() || "image/webp",
            animated,
          }
        : undefined,
      hasUnsupportedVideo: false,
    };
  }

  if (type === "location") {
    const name = message.location?.name?.trim();
    const address = message.location?.address?.trim();
    const lat = message.location?.latitude;
    const lng = message.location?.longitude;
    const coords =
      typeof lat === "number" && typeof lng === "number" ? `${lat}, ${lng}` : "";
    return {
      text: ["[геолокация]", name, address, coords].filter(Boolean).join(" "),
      hasUnsupportedVideo: false,
    };
  }

  if (type === "contacts") {
    const bits = (message.contacts || []).map((c) => {
      const name = c.name?.formatted_name?.trim() || "без имени";
      const phone = c.phones?.[0]?.phone?.trim();
      return phone ? `${name}: ${phone}` : name;
    });
    return {
      text: bits.length ? `[контакт] ${bits.join("; ")}` : "[контакт]",
      hasUnsupportedVideo: false,
    };
  }

  if (type === "button") {
    return {
      text: message.button?.text?.trim() || message.button?.payload?.trim() || "[кнопка]",
      hasUnsupportedVideo: false,
    };
  }

  if (type === "interactive") {
    const button = message.interactive?.button_reply?.title?.trim();
    if (button) return { text: button, hasUnsupportedVideo: false };
    const listTitle = message.interactive?.list_reply?.title?.trim();
    const listDesc = message.interactive?.list_reply?.description?.trim();
    if (listTitle || listDesc) {
      return {
        text: [listTitle, listDesc].filter(Boolean).join(" — "),
        hasUnsupportedVideo: false,
      };
    }
    return { text: "[ответ меню]", hasUnsupportedVideo: false };
  }

  if (type === "reaction") {
    const emoji = message.reaction?.emoji?.trim();
    return {
      text: emoji ? `[реакция: ${emoji}]` : "[реакция]",
      hasUnsupportedVideo: false,
    };
  }

  return { text: `[сообщение: ${type}]`, hasUnsupportedVideo: false };
}

export function extractInboundWhatsAppTexts(payload: unknown): WhatsAppInboundEvent[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      id?: string;
      changes?: Array<{ field?: string; value?: WaChangeValue }>;
    }>;
  };

  if (root.object !== "whatsapp_business_account") return [];

  const cfg = getWhatsAppConfig();
  const out: WhatsAppInboundEvent[] = [];

  for (const entry of root.entry ?? []) {
    if (
      cfg.businessAccountId &&
      !isPlaceholder(cfg.businessAccountId) &&
      entry.id &&
      entry.id !== cfg.businessAccountId
    ) {
      continue;
    }

    for (const change of entry.changes ?? []) {
      if (change.field && change.field !== "messages") continue;
      const value = change.value;
      if (!value || value.messaging_product !== "whatsapp") continue;

      const phoneNumberId = value.metadata?.phone_number_id?.trim();
      if (
        cfg.phoneNumberId &&
        !isPlaceholder(cfg.phoneNumberId) &&
        phoneNumberId &&
        phoneNumberId !== cfg.phoneNumberId
      ) {
        continue;
      }

      // Status-only webhooks have no messages — ignore quietly.
      if (!value.messages?.length) continue;

      const nameByWaId = new Map<string, string>();
      for (const contact of value.contacts ?? []) {
        const waId = contact.wa_id?.replace(/\D/g, "");
        const name = contact.profile?.name?.trim();
        if (waId && name) nameByWaId.set(waId, name);
      }

      for (const message of value.messages) {
        const from = message.from?.trim();
        const parsed = parseInboundMedia(message);
        const text = parsed.text?.trim();
        const messageId = message.id?.trim();
        if (!from || !text) continue;
        const fromDigits = from.replace(/\D/g, "");
        const replyToMid = message.context?.id?.trim() || undefined;
        const referral = parseWhatsAppReferral(message.referral);
        out.push({
          from,
          text: text.slice(0, 4000),
          messageId,
          timestamp: message.timestamp?.trim() || undefined,
          displayName: nameByWaId.get(fromDigits) || undefined,
          media: parsed.media,
          replyToMid,
          hasUnsupportedVideo: parsed.hasUnsupportedVideo,
          referral,
        });
      }
    }
  }

  return out;
}
