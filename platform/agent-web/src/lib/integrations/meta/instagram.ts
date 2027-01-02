import crypto from "crypto";
import type { MetaReferralAttribution } from "@/lib/integrations/meta/cool-traffic-client";
import { fetchMetaGraph } from "@/lib/integrations/meta/meta-graph-fetch";
import { fetchPublicHttps } from "@/lib/safe-remote-url";
import { claimDurableEvent } from "@/lib/inbound-store";
import {
  getCachedInstagramCreds,
  mergeCredValue,
} from "@/lib/integrations/meta/meta-channel-creds";

const PLACEHOLDER_RE =
  /^(change-me|your-|xxx|todo|placeholder|replace|insert|<|\{)/i;

export type InstagramEnvKey =
  | "INSTAGRAM_ENABLED"
  | "INSTAGRAM_APP_ID"
  | "INSTAGRAM_APP_SECRET"
  | "INSTAGRAM_PAGE_ID"
  | "INSTAGRAM_PAGE_ACCESS_TOKEN"
  | "INSTAGRAM_BUSINESS_ACCOUNT_ID"
  | "INSTAGRAM_VERIFY_TOKEN"
  | "INSTAGRAM_API_VERSION";

export type InstagramFieldStatus = {
  key: InstagramEnvKey;
  label: string;
  required: boolean;
  configured: boolean;
  preview: string | null;
};

export type InstagramConnectionStatus = {
  enabled: boolean;
  ready: boolean;
  missing: string[];
  webhookUrl: string;
  apiVersion: string;
  fields: InstagramFieldStatus[];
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
  // Tokens/secrets: never echo prefix/suffix into admin JSON (shoulder-surf / logs).
  if (!opts?.revealEnds) return "••••••••";
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function getInstagramApiVersion(): string {
  return getInstagramConfig().apiVersion;
}

export function isInstagramEnabledFlag(): boolean {
  return readEnv("INSTAGRAM_ENABLED").toLowerCase() === "true";
}

/** Instagram Login tokens (IG…) use graph.instagram.com; classic Page tokens use graph.facebook.com. */
export function isInstagramUserAccessToken(token: string): boolean {
  return /^IG/i.test(token.trim());
}

export function getInstagramGraphHost(
  token: string
): "graph.instagram.com" | "graph.facebook.com" {
  return isInstagramUserAccessToken(token) ? "graph.instagram.com" : "graph.facebook.com";
}

function instagramGraphHost(token: string): "graph.instagram.com" | "graph.facebook.com" {
  return getInstagramGraphHost(token);
}

export function getInstagramConfig() {
  const db = getCachedInstagramCreds();
  const apiVersionRaw =
    mergeCredValue(db.apiVersion, readEnv("INSTAGRAM_API_VERSION")) || "v21.0";
  const apiVersion = apiVersionRaw.startsWith("v") ? apiVersionRaw : `v${apiVersionRaw}`;
  return {
    enabled: isInstagramEnabledFlag(),
    appId: mergeCredValue(db.appId, readEnv("INSTAGRAM_APP_ID")),
    appSecret: mergeCredValue(db.appSecret, readEnv("INSTAGRAM_APP_SECRET")),
    pageId: mergeCredValue(db.pageId, readEnv("INSTAGRAM_PAGE_ID")),
    pageAccessToken: mergeCredValue(
      db.pageAccessToken,
      readEnv("INSTAGRAM_PAGE_ACCESS_TOKEN")
    ),
    businessAccountId: mergeCredValue(
      db.businessAccountId,
      readEnv("INSTAGRAM_BUSINESS_ACCOUNT_ID")
    ),
    verifyToken: mergeCredValue(db.verifyToken, readEnv("INSTAGRAM_VERIFY_TOKEN")),
    apiVersion,
  };
}

/** Full current values for admin console form prefill (auth-gated by route). */
export function getInstagramAdminValues() {
  const cfg = getInstagramConfig();
  const pick = (v: string) => (isPlaceholder(v) ? "" : v);
  return {
    appId: pick(cfg.appId),
    appSecret: "",
    pageId: pick(cfg.pageId),
    pageAccessToken: "",
    businessAccountId: pick(cfg.businessAccountId),
    verifyToken: "",
    apiVersion: pick(cfg.apiVersion) || "v21.0",
  };
}

export function getInstagramWebhookUrl(): string {
  const base = (
    process.env.AGENT_PUBLIC_URL ||
    process.env.CRM_WEBAPP_URL ||
    "http://localhost:3003"
  )
    .trim()
    .replace(/\/$/, "")
    .replace(/\/admin$/, "");
  return `${base}/api/webhooks/instagram`;
}

/** True when Meta credentials in .env are filled (channel toggle lives in AgentSettings). */
export function areInstagramCredentialsConfigured(): boolean {
  const cfg = getInstagramConfig();
  const igLogin = !isPlaceholder(cfg.pageAccessToken) && isInstagramUserAccessToken(cfg.pageAccessToken);
  // Instagram Login tokens send via /me — Page ID optional; classic Page tokens need pageId.
  const pageOk = igLogin || !isPlaceholder(cfg.pageId);
  return (
    !isPlaceholder(cfg.appId) &&
    !isPlaceholder(cfg.appSecret) &&
    pageOk &&
    !isPlaceholder(cfg.pageAccessToken) &&
    !isPlaceholder(cfg.businessAccountId) &&
    !isPlaceholder(cfg.verifyToken)
  );
}

export function getInstagramConnectionStatus(): InstagramConnectionStatus {
  const cfg = getInstagramConfig();
  const igLogin =
    !isPlaceholder(cfg.pageAccessToken) && isInstagramUserAccessToken(cfg.pageAccessToken);

  const fields: InstagramFieldStatus[] = [
    {
      key: "INSTAGRAM_APP_ID",
      label: "Meta App ID",
      required: true,
      configured: !isPlaceholder(cfg.appId),
      preview: maskSecret(cfg.appId, { revealEnds: true }),
    },
    {
      key: "INSTAGRAM_APP_SECRET",
      label: "Meta App Secret",
      required: true,
      configured: !isPlaceholder(cfg.appSecret),
      preview: maskSecret(cfg.appSecret),
    },
    {
      key: "INSTAGRAM_PAGE_ID",
      label: igLogin ? "Instagram User ID (IGSID)" : "Facebook Page ID",
      // Optional for Instagram Login tokens (send goes through /me).
      required: !igLogin,
      configured: !isPlaceholder(cfg.pageId),
      preview: maskSecret(cfg.pageId, { revealEnds: true }),
    },
    {
      key: "INSTAGRAM_PAGE_ACCESS_TOKEN",
      label: igLogin ? "Instagram Access Token" : "Page Access Token",
      required: true,
      configured: !isPlaceholder(cfg.pageAccessToken),
      preview: maskSecret(cfg.pageAccessToken),
    },
    {
      key: "INSTAGRAM_BUSINESS_ACCOUNT_ID",
      label: "Instagram Business Account ID",
      required: true,
      configured: !isPlaceholder(cfg.businessAccountId),
      preview: maskSecret(cfg.businessAccountId, { revealEnds: true }),
    },
    {
      key: "INSTAGRAM_VERIFY_TOKEN",
      label: "Webhook Verify Token",
      required: true,
      configured: !isPlaceholder(cfg.verifyToken),
      preview: maskSecret(cfg.verifyToken),
    },
    {
      key: "INSTAGRAM_API_VERSION",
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
    webhookUrl: getInstagramWebhookUrl(),
    apiVersion: cfg.apiVersion,
    fields,
  };
}

export function verifyInstagramWebhookToken(mode: string | null, token: string | null): boolean {
  if (mode !== "subscribe" || !token) return false;
  const expected = getInstagramConfig().verifyToken;
  if (isPlaceholder(expected)) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyInstagramSignature(rawBody: string, signatureHeader: string | null): boolean {
  const secret = getInstagramConfig().appSecret;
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
 * Map Instagram sender id → agent userId (digits, ≤20).
 * Always namespaced (prefix 7) so history never collides with Telegram ids.
 */
export function instagramSenderToAgentUserId(senderId: string): string {
  const trimmed = senderId.trim();
  const digest = crypto.createHash("sha256").update(`ig:${trimmed}`).digest("hex");
  const numeric = BigInt(`0x${digest.slice(0, 15)}`).toString().replace(/\D/g, "").slice(0, 18);
  return `7${numeric}`.slice(0, 20);
}

/** Returns true once per message mid (Meta webhook retries). Survives a restart. */
export function claimInstagramMessageMid(mid: string | undefined | null): boolean {
  if (!mid) return true; // no mid → process (can't dedupe)
  return claimDurableEvent("instagram", mid);
}

/** Instagram Messaging API (incl. IG Login) allows only these messaging_type values. */
export type InstagramMessagingType = "RESPONSE" | "UPDATE" | "MESSAGE_TAG" | "UTILITY";

function instagramAttachmentType(
  mimeType: string
): "image" | "audio" | "video" | "file" {
  const mime = (mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "file";
}

/** Send image/file/audio/video via public HTTPS URL (Meta fetches it). */
export async function sendInstagramAttachmentMessage(params: {
  recipientId: string;
  url: string;
  mimeType?: string;
  messagingType?: InstagramMessagingType | "HUMAN_AGENT";
}): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }> {
  const cfg = getInstagramConfig();
  if (isPlaceholder(cfg.pageAccessToken)) {
    return { ok: false, error: "Instagram токен не настроен" };
  }
  const igLogin = isInstagramUserAccessToken(cfg.pageAccessToken);
  if (!igLogin && isPlaceholder(cfg.pageId)) {
    return { ok: false, error: "Instagram токен/Page ID не настроены" };
  }

  const mediaUrl = params.url.trim();
  if (!mediaUrl.startsWith("https://")) {
    return { ok: false, error: "Нужен публичный https URL для вложения" };
  }

  const allowed: InstagramMessagingType[] = [
    "RESPONSE",
    "UPDATE",
    "MESSAGE_TAG",
    "UTILITY",
  ];
  const requested = params.messagingType || "RESPONSE";
  const messagingType: InstagramMessagingType = allowed.includes(
    requested as InstagramMessagingType
  )
    ? (requested as InstagramMessagingType)
    : "RESPONSE";

  const host = instagramGraphHost(cfg.pageAccessToken);
  const actor = igLogin ? "me" : encodeURIComponent(cfg.pageId);
  const url = `https://${host}/${cfg.apiVersion}/${actor}/messages`;
  const attType = instagramAttachmentType(params.mimeType || "");

  try {
    const res = await fetchMetaGraph(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.pageAccessToken}`,
      },
      body: JSON.stringify({
        recipient: { id: params.recipientId },
        messaging_type: messagingType,
        message: {
          attachment: {
            type: attType,
            payload: { url: mediaUrl, is_reusable: true },
          },
        },
      }),
      timeoutMs: 30_000,
    });
    const data = (await res.json().catch(() => ({}))) as {
      message_id?: string;
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        error: data.error?.message || `Graph API ${res.status}`,
      };
    }
    const messageId =
      typeof data.message_id === "string" && data.message_id.trim()
        ? data.message_id.trim()
        : undefined;
    return { ok: true, messageId };
  } catch (error) {
    console.error("[instagram] send attachment failed", error);
    return { ok: false, error: "Не удалось отправить файл в Instagram" };
  }
}

export async function sendInstagramTextMessage(params: {
  recipientId: string;
  text: string;
  /**
   * Default RESPONSE (24h customer-care window).
   * Note: HUMAN_AGENT is Messenger-only and rejected by Instagram API.
   */
  messagingType?: InstagramMessagingType | "HUMAN_AGENT";
}): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }> {
  const cfg = getInstagramConfig();
  if (isPlaceholder(cfg.pageAccessToken)) {
    return { ok: false, error: "Instagram токен не настроен" };
  }
  const igLogin = isInstagramUserAccessToken(cfg.pageAccessToken);
  if (!igLogin && isPlaceholder(cfg.pageId)) {
    return { ok: false, error: "Instagram токен/Page ID не настроены" };
  }

  const text = params.text.trim().slice(0, 1000);
  if (!text) return { ok: false, error: "Пустое сообщение" };

  // Instagram Graph rejects Messenger-only HUMAN_AGENT — map to RESPONSE.
  const allowed: InstagramMessagingType[] = [
    "RESPONSE",
    "UPDATE",
    "MESSAGE_TAG",
    "UTILITY",
  ];
  const requested = params.messagingType || "RESPONSE";
  const messagingType: InstagramMessagingType = allowed.includes(
    requested as InstagramMessagingType
  )
    ? (requested as InstagramMessagingType)
    : "RESPONSE";
  const host = instagramGraphHost(cfg.pageAccessToken);
  // IG Login: /me/messages; Facebook Page token: /{page-id}/messages
  const actor = igLogin
    ? "me"
    : encodeURIComponent(cfg.pageId);
  const url = `https://${host}/${cfg.apiVersion}/${actor}/messages`;

  try {
    const res = await fetchMetaGraph(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.pageAccessToken}`,
      },
      body: JSON.stringify({
        recipient: { id: params.recipientId },
        messaging_type: messagingType,
        message: { text },
      }),
      timeoutMs: 20_000,
    });
    const data = (await res.json().catch(() => ({}))) as {
      message_id?: string;
      error?: { message?: string; code?: number; error_subcode?: number };
    };
    if (!res.ok) {
      return {
        ok: false,
        error: data.error?.message || `Graph API ${res.status}`,
      };
    }
    const messageId =
      typeof data.message_id === "string" && data.message_id.trim()
        ? data.message_id.trim()
        : undefined;
    return { ok: true, messageId };
  } catch (error) {
    console.error("[instagram] send failed", error);
    return { ok: false, error: "Не удалось отправить в Instagram" };
  }
}

export async function sendInstagramQuickReplyMessage(params: {
  recipientId: string;
  text: string;
  quickReplies: Array<{ title: string; payload: string }>;
  messagingType?: InstagramMessagingType | "HUMAN_AGENT";
}): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }> {
  const cfg = getInstagramConfig();
  if (isPlaceholder(cfg.pageAccessToken)) {
    return { ok: false, error: "Instagram токен не настроен" };
  }
  const igLogin = isInstagramUserAccessToken(cfg.pageAccessToken);
  if (!igLogin && isPlaceholder(cfg.pageId)) {
    return { ok: false, error: "Instagram токен/Page ID не настроены" };
  }

  const text = params.text.trim().slice(0, 1000);
  if (!text) return { ok: false, error: "Пустое сообщение" };

  const quickReplies = params.quickReplies
    .filter((qr) => qr.title.trim() && qr.payload.trim())
    .slice(0, 13)
    .map((qr) => ({
      content_type: "text" as const,
      title: qr.title.trim().slice(0, 20),
      payload: qr.payload.trim().slice(0, 100),
    }));
  if (!quickReplies.length) {
    return sendInstagramTextMessage({
      recipientId: params.recipientId,
      text,
      messagingType: params.messagingType,
    });
  }

  const allowed: InstagramMessagingType[] = [
    "RESPONSE",
    "UPDATE",
    "MESSAGE_TAG",
    "UTILITY",
  ];
  const requested = params.messagingType || "RESPONSE";
  const messagingType: InstagramMessagingType = allowed.includes(
    requested as InstagramMessagingType
  )
    ? (requested as InstagramMessagingType)
    : "RESPONSE";
  const host = instagramGraphHost(cfg.pageAccessToken);
  const actor = igLogin ? "me" : encodeURIComponent(cfg.pageId);
  const url = `https://${host}/${cfg.apiVersion}/${actor}/messages`;

  try {
    const res = await fetchMetaGraph(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.pageAccessToken}`,
      },
      body: JSON.stringify({
        recipient: { id: params.recipientId },
        messaging_type: messagingType,
        message: { text, quick_replies: quickReplies },
      }),
      timeoutMs: 20_000,
    });
    const data = (await res.json().catch(() => ({}))) as {
      message_id?: string;
      error?: { message?: string };
    };
    if (!res.ok) {
      // Фоллбэк на обычное текстовое сообщение, если Meta отклонила quick_replies
      return sendInstagramTextMessage({
        recipientId: params.recipientId,
        text,
        messagingType,
      });
    }
    const messageId =
      typeof data.message_id === "string" && data.message_id.trim()
        ? data.message_id.trim()
        : undefined;
    return { ok: true, messageId };
  } catch (error) {
    console.error("[instagram] quick reply send failed", error);
    return sendInstagramTextMessage({
      recipientId: params.recipientId,
      text,
      messagingType,
    });
  }
}

/** Best-effort profile for inbox displayName (username preferred) + is_user_follow_business. */
export async function fetchInstagramSenderProfile(senderId: string): Promise<{
  displayName: string | null;
  profilePic?: string | null;
  isFollower?: boolean | null;
}> {
  const cfg = getInstagramConfig();
  if (isPlaceholder(cfg.pageAccessToken) || !senderId.trim()) {
    return { displayName: null, profilePic: null, isFollower: null };
  }
  const idPart = encodeURIComponent(senderId.trim());
  const host = instagramGraphHost(cfg.pageAccessToken);
  const authHeaders = { Authorization: `Bearer ${cfg.pageAccessToken}` };

  try {
    // Сначала пробуем получить аватарку и статус подписки; при HTTP 400 — ступенчатый фоллбэк
    let res = await fetchMetaGraph(
      `https://${host}/${cfg.apiVersion}/${idPart}?fields=name,username,profile_pic,is_user_follow_business`,
      { headers: authHeaders, timeoutMs: 10_000 }
    );
    if (res.status === 400) {
      await res.body?.cancel().catch(() => {});
      res = await fetchMetaGraph(
        `https://${host}/${cfg.apiVersion}/${idPart}?fields=name,username,profile_pic`,
        { headers: authHeaders, timeoutMs: 10_000 }
      );
    }
    if (res.status === 400) {
      await res.body?.cancel().catch(() => {});
      res = await fetchMetaGraph(
        `https://${host}/${cfg.apiVersion}/${idPart}?fields=name,username`,
        { headers: authHeaders, timeoutMs: 10_000 }
      );
    }
    const data = (await res.json().catch(() => ({}))) as {
      name?: string;
      username?: string;
      profile_pic?: string;
      is_user_follow_business?: boolean;
    };
    if (!res.ok) return { displayName: null, profilePic: null, isFollower: null };
    const username = data.username?.trim();
    const name = data.name?.trim();
    const profilePic =
      typeof data.profile_pic === "string" &&
      data.profile_pic.trim().startsWith("https://")
        ? data.profile_pic.trim()
        : null;
    const isFollower =
      typeof data.is_user_follow_business === "boolean"
        ? data.is_user_follow_business
        : null;
    if (username) return { displayName: `@${username}`, profilePic, isFollower };
    if (name) return { displayName: name, profilePic, isFollower };
    return { displayName: null, profilePic, isFollower };
  } catch {
    return { displayName: null, profilePic: null, isFollower: null };
  }
}

type IgMessagingEvent = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  referral?: Record<string, unknown>;
  postback?: {
    mid?: string;
    title?: string;
    payload?: string;
    referral?: Record<string, unknown>;
  };
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    is_deleted?: boolean;
    referral?: Record<string, unknown>;
    reply_to?: {
      mid?: string;
      story?: { url?: string; id?: string };
    };
    attachments?: Array<{
      type?: string;
      payload?: {
        url?: string;
        title?: string;
        video_id?: string;
      };
    }>;
  };
  reply_to?: {
    mid?: string;
    story?: { url?: string; id?: string };
  };
};

export type InstagramInboundAttachment = {
  type: string;
  url: string;
  /** Optional title from Meta (ig_reel / share). */
  title?: string;
  /** Meta video/media id when present (not always a public shortcode). */
  videoId?: string;
  /**
   * True for share/reel/plain video — keep CDN url for inbox, do not send bytes to LLM.
   */
  linkOnly?: boolean;
};

/** MIME marker for IG share/reel/video links stored in inbox meta. */
export const INSTAGRAM_SHARE_LINK_MIME = "application/x-instagram-share";

export function instagramShareLinkLabel(type: string | undefined): string {
  const t = (type || "").toLowerCase();
  if (t === "ig_reel" || t === "reel") return "Reel";
  if (t === "share" || t === "ig_post") return "Пост";
  if (t === "video") return "Видео";
  if (t === "story_mention") return "Stories";
  return "Вложение";
}

export type InstagramReplyTo = {
  mid?: string;
  storyUrl?: string;
  storyId?: string;
};

export type InstagramInboundEvent = {
  senderId: string;
  text: string;
  mid?: string;
  timestamp?: number;
  attachments: InstagramInboundAttachment[];
  /** True when Meta sent ig_reel / reel (or share that looks like a reel). */
  hasReel: boolean;
  /** True when Meta sent story_mention attachment. */
  hasStoryMention: boolean;
  /** CDN URL упоминания в Stories, если передан Meta. */
  storyMentionUrl?: string;
  /** Plain video DM (not a voice audioclip) — agent cannot watch. */
  hasUnsupportedVideo: boolean;
  /** Attachment types that were not downloaded (placeholders only). */
  placeholderTypes: string[];
  /** User tapped “reply” on a previous DM (or story). */
  replyTo?: InstagramReplyTo;
  /** Метаданные рекламного перехода (Click-to-Instagram-Direct). */
  referral?: MetaReferralAttribution;
};

function parseInstagramReferral(raw: unknown): MetaReferralAttribution | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const refObj = raw as Record<string, unknown>;
  const str = (obj: Record<string, unknown>, key: string): string | undefined =>
    typeof obj[key] === "string" && obj[key].trim() ? obj[key].trim() : undefined;

  const adsCtx =
    refObj.ads_context_data &&
    typeof refObj.ads_context_data === "object" &&
    !Array.isArray(refObj.ads_context_data)
      ? (refObj.ads_context_data as Record<string, unknown>)
      : null;

  const adId = str(refObj, "ad_id") || (adsCtx ? str(adsCtx, "ad_id") : undefined);
  const campaignId =
    str(refObj, "campaign_id") || (adsCtx ? str(adsCtx, "campaign_id") : undefined);
  const ctwaClid = str(refObj, "ctwa_clid");
  const ref = str(refObj, "ref");
  const sourceId = str(refObj, "source_id") || adId;
  const sourceType = str(refObj, "source_type") || str(refObj, "source");
  const sourceUrl = str(refObj, "source_url") || (adsCtx ? str(adsCtx, "ad_title") : undefined);

  if (!adId && !ctwaClid && !ref && !sourceId && !sourceType && !adsCtx) {
    return undefined;
  }

  return {
    ctwaClid,
    adId,
    campaignId,
    sourceId,
    sourceType,
    sourceUrl,
    ref,
    rawReferral: refObj,
  };
}

export const INSTAGRAM_REEL_REPLY =
  "Спасибо! Я вижу, что вы отправили Reel (или поделились постом). К сожалению, я не могу просматривать такие вложения — напишите вопрос текстом, и я с радостью помогу.";

export const UNSUPPORTED_VIDEO_REPLY =
  "Спасибо! Я вижу, что вы отправили видео. К сожалению, я не могу просматривать видео — напишите вопрос текстом, и я с радостью помогу.";

export function isInstagramReelType(type: string | undefined): boolean {
  const t = (type || "").toLowerCase();
  return t === "ig_reel" || t === "reel";
}

function attachmentPlaceholder(type: string | undefined): string {
  switch ((type || "").toLowerCase()) {
    case "image":
      return "[фото]";
    case "video":
      return "[видео]";
    case "audio":
      return "[аудио]";
    case "story_mention":
      return "[упоминание в stories]";
    case "share":
    case "ig_post":
      return "[пост]";
    case "ig_reel":
    case "reel":
      return "[reel]";
    case "sticker":
    case "like_heart":
      return "[стикер]";
    case "file":
      return "[файл]";
    default:
      return "[вложение]";
  }
}

function guessMimeFromBytes(
  bytes: Buffer,
  headerType: string | null,
  url: string,
  igType: string
): string {
  const header = (headerType || "").split(";")[0].trim().toLowerCase();
  if (header && header !== "application/octet-stream" && header !== "binary/octet-stream") {
    return header === "image/jpg" ? "image/jpeg" : header;
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.length >= 5 && bytes.toString("ascii", 0, 5) === "%PDF-") {
    return "application/pdf";
  }
  const lower = url.toLowerCase().split("?")[0] || "";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (igType === "image") return "image/jpeg";
  if (igType === "video") return "video/mp4";
  if (igType === "audio") return "audio/mpeg";
  return "application/octet-stream";
}

function filenameFromResponse(
  contentDisposition: string | null,
  url: string,
  index: number,
  mimeType: string
): string {
  const cd = contentDisposition || "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1]).slice(0, 180);
    } catch {
      /* ignore */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  if (plain?.[1]) return plain[1].trim().slice(0, 180);

  try {
    const pathPart = new URL(url).pathname.split("/").pop() || "";
    if (pathPart && pathPart.includes(".")) return pathPart.slice(0, 180);
  } catch {
    /* ignore */
  }

  const ext =
    mimeType === "application/pdf"
      ? "pdf"
      : mimeType === "image/png"
        ? "png"
        : mimeType === "image/webp"
          ? "webp"
          : mimeType === "image/gif"
            ? "gif"
            : mimeType.startsWith("image/")
              ? "jpg"
              : mimeType.startsWith("video/")
                ? "mp4"
                : mimeType.startsWith("audio/")
                  ? "mp3"
                  : mimeType.startsWith("text/")
                    ? "txt"
                    : "bin";
  return `instagram-${index + 1}.${ext}`;
}

/** Align with inbox image cap so vision + AdminInbox see the same files. */
const MAX_IG_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** Voice notes for Whisper — larger than vision-attachment limit. */
export const MAX_IG_AUDIO_BYTES = 20 * 1024 * 1024;

/** Instagram voice notes often arrive as file/video named audioclip-*.mp4. */
export function looksLikeVoiceNote(
  name: string,
  mimeType: string,
  igType?: string
): boolean {
  const type = (igType || "").toLowerCase();
  if (type === "audio") return true;
  const mime = (mimeType || "").toLowerCase();
  if (mime.startsWith("audio/") || mime === "application/ogg") return true;
  const n = (name || "").toLowerCase();
  if (/\.(ogg|oga|opus|mp3|m4a|wav|webm)$/i.test(n)) return true;
  if (/audioclip|voice[_-]?note|(^|[^a-z])voice\.(mp4|m4a|ogg|mp3)/i.test(n)) {
    return true;
  }
  return false;
}

export function voiceMimeForInbox(name: string, mimeType: string): string {
  const mime = (mimeType || "").toLowerCase();
  if (mime.startsWith("audio/") || mime === "application/ogg") return mime;
  const n = (name || "").toLowerCase();
  if (n.endsWith(".ogg") || n.endsWith(".oga") || n.endsWith(".opus")) return "audio/ogg";
  if (n.endsWith(".mp3")) return "audio/mpeg";
  if (n.endsWith(".wav")) return "audio/wav";
  if (n.endsWith(".webm")) return "audio/webm";
  if (n.endsWith(".m4a") || n.endsWith(".mp4")) return "audio/mp4";
  return "audio/mp4";
}

/** Download Instagram CDN attachment (image/file/…) for agent + inbox. */
export async function downloadInstagramAttachment(params: {
  url: string;
  type: string;
  index: number;
  /** Override size cap (e.g. voice → Whisper). */
  maxBytes?: number;
}): Promise<{
  name: string;
  mimeType: string;
  dataBase64: string;
  sourceRef: string;
  source: "instagram";
} | null> {
  const url = params.url.trim();
  if (!/^https:\/\//i.test(url)) return null;
  const igType = (params.type || "").toLowerCase();
  const maxBytes =
    params.maxBytes ??
    (igType === "audio" ? MAX_IG_AUDIO_BYTES : MAX_IG_ATTACHMENT_BYTES);
  try {
    const res = await fetchPublicHttps(url, {
      signal: AbortSignal.timeout(25_000),
      headers: { Accept: "*/*" },
    });
    if (!res || !res.ok) return null;
    const ab = await res.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > maxBytes) return null;
    const bytes = Buffer.from(ab);
    const mimeType = guessMimeFromBytes(
      bytes,
      res.headers.get("content-type"),
      url,
      igType
    );
    const name = filenameFromResponse(
      res.headers.get("content-disposition"),
      url,
      params.index,
      mimeType
    );
    return {
      name,
      mimeType,
      dataBase64: bytes.toString("base64"),
      sourceRef: url.slice(0, 2048),
      source: "instagram",
    };
  } catch (error) {
    console.error("[instagram] attachment download failed", error);
    return null;
  }
}

export type InstagramInboundComment = {
  commentId: string;
  senderId: string;
  username?: string;
  text: string;
  mediaId?: string;
  parentId?: string;
  /** True when webhook field was live_comments. */
  live?: boolean;
};

/**
 * Meta docs type ids as "numeric string"; some payloads still use JSON numbers.
 * Only coerce safe integers — larger values already lost precision in JSON.parse.
 */
function igIdString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  return "";
}

/**
 * Extract inbound Instagram post/reel/live comments from Meta webhooks
 * (`comments` / `live_comments` fields). Supports Facebook Login and Instagram Login shapes.
 */
export function extractInboundInstagramComments(
  payload: unknown
): InstagramInboundComment[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      id?: string | number;
      // Classic: changes[].field
      changes?: Array<{ field?: string; value?: Record<string, unknown> }>;
      // Instagram Login sometimes flattens field/value onto the entry.
      field?: string;
      value?: Record<string, unknown>;
    }>;
  };

  if (root.object !== "instagram" && root.object !== "page") return [];

  const cfg = getInstagramConfig();
  const ourIds = new Set(
    [cfg.businessAccountId, cfg.pageId].filter((id) => id && !isPlaceholder(id))
  );

  const out: InstagramInboundComment[] = [];
  const seenCommentIds = new Set<string>();

  const pushFromValue = (
    fieldRaw: string | undefined,
    value: Record<string, unknown> | undefined,
    entryAccountId?: string
  ) => {
    const field = (fieldRaw || "").toLowerCase();
    if (field !== "comments" && field !== "live_comments") return;
    if (!value || typeof value !== "object") return;

    // Prefer events for our IG professional account when entry.id is present.
    if (
      entryAccountId &&
      ourIds.size > 0 &&
      !ourIds.has(entryAccountId)
    ) {
      return;
    }

    const commentId =
      igIdString(value.id) || igIdString(value.comment_id);
    if (!commentId) return;
    if (seenCommentIds.has(commentId)) return;
    seenCommentIds.add(commentId);

    const from =
      value.from && typeof value.from === "object" && !Array.isArray(value.from)
        ? (value.from as Record<string, unknown>)
        : null;
    const senderId =
      igIdString(from?.id) ||
      igIdString(value.from_id) ||
      igIdString(from?.self_ig_scoped_id);
    if (!senderId) return;
    // Skip our own comments (echo of public replies).
    if (ourIds.has(senderId)) return;

    const username =
      (from && typeof from.username === "string" && from.username.trim()) ||
      (typeof value.username === "string" && value.username.trim()) ||
      undefined;

    const textRaw = typeof value.text === "string" ? value.text.trim() : "";
    const text = textRaw || "[комментарий без текста]";

    const media =
      value.media && typeof value.media === "object" && !Array.isArray(value.media)
        ? (value.media as Record<string, unknown>)
        : null;
    const mediaId =
      igIdString(media?.id) || igIdString(value.media_id) || undefined;

    const parentId = igIdString(value.parent_id) || undefined;

    out.push({
      commentId,
      senderId,
      username: username || undefined,
      text: text.slice(0, 4000),
      mediaId,
      parentId,
      live: field === "live_comments",
    });
  };

  for (const entry of root.entry ?? []) {
    const entryAccountId = igIdString(entry.id) || undefined;
    // Flattened Instagram Login shape.
    if (entry.field || entry.value) {
      pushFromValue(entry.field, entry.value, entryAccountId);
    }
    for (const change of entry.changes ?? []) {
      pushFromValue(change.field, change.value, entryAccountId);
    }
  }
  return out;
}

/** Public reply under an Instagram comment (Comment Moderation API). */
export async function sendInstagramCommentReply(params: {
  commentId: string;
  text: string;
}): Promise<{ ok: true; replyId?: string } | { ok: false; error: string }> {
  const cfg = getInstagramConfig();
  if (isPlaceholder(cfg.pageAccessToken)) {
    return { ok: false, error: "Instagram токен не настроен" };
  }
  const commentId = params.commentId.trim();
  if (!commentId) return { ok: false, error: "Нет comment_id" };

  // IG comment length limit is 2200; keep headroom for safety.
  const text = params.text.trim().slice(0, 2200);
  if (!text) return { ok: false, error: "Пустой ответ" };

  const host = instagramGraphHost(cfg.pageAccessToken);
  const url = `https://${host}/${cfg.apiVersion}/${encodeURIComponent(commentId)}/replies`;

  try {
    const res = await fetchMetaGraph(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.pageAccessToken}`,
      },
      body: JSON.stringify({ message: text }),
      timeoutMs: 20_000,
    });
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        error: data.error?.message || `Graph API ${res.status}`,
      };
    }
    return {
      ok: true,
      replyId: typeof data.id === "string" && data.id.trim() ? data.id.trim() : undefined,
    };
  } catch (error) {
    console.error("[instagram] comment reply failed", error);
    return { ok: false, error: "Не удалось ответить на комментарий Instagram" };
  }
}

export function extractInboundInstagramTexts(payload: unknown): InstagramInboundEvent[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as {
    object?: string;
    entry?: Array<{ messaging?: IgMessagingEvent[] }>;
  };

  // Instagram webhooks may arrive as object=instagram or object=page
  if (root.object !== "instagram" && root.object !== "page") return [];

  const cfg = getInstagramConfig();
  const allowedRecipients = new Set(
    [cfg.pageId, cfg.businessAccountId].filter((id) => id && !isPlaceholder(id))
  );

  const out: InstagramInboundEvent[] = [];
  for (const entry of root.entry ?? []) {
    for (const event of entry.messaging ?? []) {
      const senderId = event.sender?.id?.trim();
      const recipientId = event.recipient?.id?.trim();
      const mid = event.message?.mid?.trim();
      if (!senderId || !event.message) continue;
      if (event.message.is_echo || event.message.is_deleted) continue;
      if (
        allowedRecipients.size > 0 &&
        recipientId &&
        !allowedRecipients.has(recipientId)
      ) {
        continue;
      }

      const rawText = event.message.text?.trim() || "";
      const attachments: InstagramInboundAttachment[] = [];
      const placeholderBits: string[] = [];
      const placeholderTypes: string[] = [];
      let hasReel = false;
      let hasStoryMention = false;
      let storyMentionUrl: string | undefined;
      let hasUnsupportedVideo = false;
      for (const att of event.message.attachments || []) {
        const type = (att.type || "").toLowerCase() || "unknown";
        const payload = att.payload || {};
        const url = typeof payload.url === "string" ? payload.url.trim() : "";
        const title =
          typeof payload.title === "string" && payload.title.trim()
            ? payload.title.trim().slice(0, 180)
            : undefined;
        const videoId =
          typeof payload.video_id === "string" && payload.video_id.trim()
            ? payload.video_id.trim()
            : undefined;
        if (isInstagramReelType(type)) {
          hasReel = true;
        }
        // Shared media in DMs is often a Reel / post.
        if (type === "share" || type === "ig_post") {
          hasReel = true;
        }
        // Stickers with CDN url → treat as image for vision.
        if (url && (type === "sticker" || type === "like_heart")) {
          attachments.push({ type: "image", url });
          placeholderBits.push(attachmentPlaceholder(type));
          continue;
        }
        // Voice-looking video (audioclip-*.mp4) still downloads; plain video keeps link only.
        if (url && type === "video") {
          if (looksLikeVoiceNote(url, "", "video")) {
            attachments.push({ type, url });
          } else {
            hasUnsupportedVideo = true;
            placeholderTypes.push(type);
            const label = attachmentPlaceholder(type);
            placeholderBits.push(`${label} ${url}`.trim());
            attachments.push({ type, url, title, videoId, linkOnly: true });
          }
          continue;
        }
        // Reel / shared post — keep Meta CDN url for inbox (public permalink usually unavailable).
        if (
          url &&
          (isInstagramReelType(type) || type === "share" || type === "ig_post" || type === "story_mention")
        ) {
          if (type === "story_mention") {
            hasStoryMention = true;
            storyMentionUrl = url;
          }
          const label = attachmentPlaceholder(type);
          placeholderBits.push(`${label} ${url}`.trim());
          attachments.push({ type, url, title, videoId, linkOnly: true });
          placeholderTypes.push(type);
          continue;
        }
        if (type === "story_mention") {
          hasStoryMention = true;
          if (url) storyMentionUrl = url;
        }
        // Meta sends downloadable CDN urls for image/file/audio.
        if (url && (type === "image" || type === "file" || type === "audio")) {
          attachments.push({ type, url });
          continue;
        }
        if (type === "video") {
          hasUnsupportedVideo = true;
        }
        placeholderTypes.push(type);
        placeholderBits.push(attachmentPlaceholder(type));
      }
      // Downloaded attachments are passed separately — don't duplicate placeholders.
      const text = [rawText, ...placeholderBits].filter(Boolean).join(" ").trim();
      if (!text && attachments.length === 0) continue;

      const replyRaw = event.message.reply_to || event.reply_to;
      const replyToMid =
        typeof replyRaw?.mid === "string" && replyRaw.mid.trim()
          ? replyRaw.mid.trim()
          : undefined;
      const storyUrl =
        typeof replyRaw?.story?.url === "string" && replyRaw.story.url.trim()
          ? replyRaw.story.url.trim()
          : undefined;
      const storyId =
        typeof replyRaw?.story?.id === "string" && replyRaw.story.id.trim()
          ? replyRaw.story.id.trim()
          : undefined;
      const replyTo =
        replyToMid || storyUrl || storyId
          ? { mid: replyToMid, storyUrl, storyId }
          : undefined;

      const referral = parseInstagramReferral(
        event.referral || event.message.referral || event.postback?.referral
      );

      out.push({
        senderId,
        text: text.slice(0, 4000),
        mid,
        timestamp: typeof event.timestamp === "number" ? event.timestamp : undefined,
        attachments: attachments.slice(0, 20),
        hasReel,
        hasStoryMention,
        storyMentionUrl,
        hasUnsupportedVideo,
        placeholderTypes,
        replyTo,
        referral,
      });
    }
  }
  return out;
}

export type InstagramInboundMention = {
  mediaId?: string;
  commentId?: string;
  senderId?: string;
  username?: string;
};

/** Извлекает события упоминаний аккаунта (changes[].field === "mentions"). */
export function extractInboundInstagramMentions(
  payload: unknown
): InstagramInboundMention[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      id?: string | number;
      changes?: Array<{ field?: string; value?: Record<string, unknown> }>;
      field?: string;
      value?: Record<string, unknown>;
    }>;
  };
  if (root.object !== "instagram" && root.object !== "page") return [];

  const cfg = getInstagramConfig();
  const ourIds = new Set(
    [cfg.businessAccountId, cfg.pageId].filter((id) => id && !isPlaceholder(id))
  );
  const out: InstagramInboundMention[] = [];
  const seen = new Set<string>();

  const pushMention = (
    fieldRaw: string | undefined,
    value: Record<string, unknown> | undefined
  ) => {
    if ((fieldRaw || "").toLowerCase() !== "mentions") return;
    if (!value || typeof value !== "object") return;
    const from =
      value.from && typeof value.from === "object" && !Array.isArray(value.from)
        ? (value.from as Record<string, unknown>)
        : null;
    const senderId = igIdString(from?.id) || igIdString(value.sender_id) || undefined;
    if (senderId && ourIds.has(senderId)) return;
    const mediaId = igIdString(value.media_id) || undefined;
    const commentId = igIdString(value.comment_id) || undefined;
    const username =
      (from && typeof from.username === "string" && from.username.trim()) ||
      (typeof value.username === "string" && value.username.trim()) ||
      undefined;
    const key = `${mediaId || ""}:${commentId || ""}:${senderId || ""}`;
    if (!key.replace(/:/g, "") || seen.has(key)) return;
    seen.add(key);
    out.push({ mediaId, commentId, senderId, username });
  };

  for (const entry of root.entry ?? []) {
    if (entry.field || entry.value) {
      pushMention(entry.field, entry.value);
    }
    for (const change of entry.changes ?? []) {
      pushMention(change.field, change.value);
    }
  }
  return out;
}

export type InstagramReferralOnlyEvent = {
  senderId: string;
  timestamp?: number;
  referral: MetaReferralAttribution;
};

/**
 * Извлекает отдельные события referral / postback.referral без вложенного message
 * (например, при переходе из рекламы без первого текстового сообщения).
 */
export function extractInboundInstagramReferrals(
  payload: unknown
): InstagramReferralOnlyEvent[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as {
    object?: string;
    entry?: Array<{ messaging?: IgMessagingEvent[] }>;
  };

  if (root.object !== "instagram" && root.object !== "page") return [];

  const cfg = getInstagramConfig();
  const allowedRecipients = new Set(
    [cfg.pageId, cfg.businessAccountId].filter((id) => id && !isPlaceholder(id))
  );

  const out: InstagramReferralOnlyEvent[] = [];
  for (const entry of root.entry ?? []) {
    for (const event of entry.messaging ?? []) {
      if (event.message) continue;
      const senderId = event.sender?.id?.trim();
      const recipientId = event.recipient?.id?.trim();
      if (!senderId) continue;
      if (
        allowedRecipients.size > 0 &&
        recipientId &&
        !allowedRecipients.has(recipientId)
      ) {
        continue;
      }
      const referral = parseInstagramReferral(
        event.referral || event.postback?.referral
      );
      if (!referral) continue;
      out.push({
        senderId,
        timestamp: typeof event.timestamp === "number" ? event.timestamp : undefined,
        referral,
      });
    }
  }
  return out;
}
