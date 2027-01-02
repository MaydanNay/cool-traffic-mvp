import {
  areInstagramCredentialsConfigured,
  getInstagramApiVersion,
  getInstagramConfig,
  getInstagramGraphHost,
} from "@/lib/instagram";
import type { AgentChannel } from "@/lib/conversations";
import { hydrateMetaChannelCreds } from "@/lib/meta-channel-creds";
import { getTelegramBotToken } from "@/lib/telegram-channel";
import { parseWazzupPlatformMeta } from "@/lib/wazzup";
import { fetchPublicHttps, isPublicHttpsUrl } from "@/lib/safe-remote-url";

export type AvatarFetchResult =
  | { ok: true; bytes: Buffer; contentType: string }
  | { ok: false; reason: string };

const avatarCache = new Map<
  string,
  { bytes: Buffer; contentType: string; expiresAt: number }
>();
const AVATAR_CACHE_TTL_MS = 60 * 60 * 1000;

function cacheGet(key: string) {
  const hit = avatarCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    avatarCache.delete(key);
    return null;
  }
  return hit;
}

function cacheSet(key: string, bytes: Buffer, contentType: string) {
  avatarCache.set(key, {
    bytes,
    contentType,
    expiresAt: Date.now() + AVATAR_CACHE_TTL_MS,
  });
}

function guessImageContentType(
  headerType: string | null,
  filePath?: string | null,
  bytes?: Buffer
): string | null {
  const header = (headerType || "").split(";")[0].trim().toLowerCase();
  if (header.startsWith("image/")) {
    return header === "image/jpg" ? "image/jpeg" : header;
  }

  const path = (filePath || "").toLowerCase();
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".gif")) return "image/gif";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";

  // Telegram file CDN often returns application/octet-stream for JPEGs.
  if (
    header === "application/octet-stream" ||
    header === "binary/octet-stream" ||
    !header
  ) {
    if (bytes && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return "image/jpeg";
    }
    if (
      bytes &&
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      return "image/png";
    }
    if (path.includes("photos/") || path.includes("file_")) return "image/jpeg";
  }

  return null;
}

async function fetchBinary(
  url: string,
  init?: RequestInit,
  filePathHint?: string | null
): Promise<{ bytes: Buffer; contentType: string } | null> {
  try {
    const res = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > 5_000_000) return null;
    const bytes = Buffer.from(ab);
    const contentType = guessImageContentType(
      res.headers.get("content-type"),
      filePathHint || url,
      bytes
    );
    if (!contentType) return null;
    return { bytes, contentType };
  } catch {
    return null;
  }
}

export async function fetchTelegramAvatar(
  platformUserId: string
): Promise<AvatarFetchResult> {
  await hydrateMetaChannelCreds();
  const token = getTelegramBotToken();
  if (!token) return { ok: false, reason: "CLIENT_BOT_TOKEN missing" };
  if (!/^\d{1,20}$/.test(platformUserId)) {
    return { ok: false, reason: "invalid telegram user id" };
  }

  const cacheKey = `tg:${platformUserId}`;
  const cached = cacheGet(cacheKey);
  if (cached) return { ok: true, bytes: cached.bytes, contentType: cached.contentType };

  try {
    const photosRes = await fetch(
      `https://api.telegram.org/bot${token}/getUserProfilePhotos?user_id=${platformUserId}&limit=1`,
      { signal: AbortSignal.timeout(12_000) }
    );
    const photos = (await photosRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: {
        total_count?: number;
        photos?: Array<Array<{ file_id: string; width: number }>>;
      };
    };
    if (!photos.ok || !photos.result?.photos?.length) {
      return { ok: false, reason: "no telegram photo" };
    }

    const sizes = photos.result.photos[0];
    // Prefer a mid-size photo for inbox thumbnails.
    const pick =
      sizes.find((s) => s.width >= 160 && s.width <= 320) ||
      sizes[Math.min(1, sizes.length - 1)] ||
      sizes[0];
    if (!pick?.file_id) return { ok: false, reason: "no telegram file_id" };

    const fileRes = await fetch(
      `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(pick.file_id)}`,
      { signal: AbortSignal.timeout(12_000) }
    );
    const fileData = (await fileRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { file_path?: string };
    };
    const filePath = fileData.result?.file_path;
    if (!fileData.ok || !filePath) {
      return { ok: false, reason: "telegram getFile failed" };
    }

    const binary = await fetchBinary(
      `https://api.telegram.org/file/bot${token}/${filePath}`,
      undefined,
      filePath
    );
    if (!binary) return { ok: false, reason: "telegram download failed" };

    cacheSet(cacheKey, binary.bytes, binary.contentType);
    return { ok: true, ...binary };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "telegram avatar error",
    };
  }
}

export async function fetchInstagramAvatar(
  platformUserId: string
): Promise<AvatarFetchResult> {
  await hydrateMetaChannelCreds();
  if (!areInstagramCredentialsConfigured()) {
    return { ok: false, reason: "instagram not configured" };
  }
  const cfg = getInstagramConfig();
  const igsid = platformUserId.trim();
  if (!igsid) return { ok: false, reason: "missing igsid" };

  const cacheKey = `ig:${igsid}`;
  const cached = cacheGet(cacheKey);
  if (cached) return { ok: true, bytes: cached.bytes, contentType: cached.contentType };

  try {
    const version = getInstagramApiVersion();
    const host = getInstagramGraphHost(cfg.pageAccessToken);
    // Instagram Login → graph.instagram.com + profile_pic (not profile_picture_url).
    // Classic Page token → graph.facebook.com with the same field.
    const url =
      `https://${host}/${version}/${encodeURIComponent(igsid)}` +
      `?fields=profile_pic,name,username&access_token=${encodeURIComponent(cfg.pageAccessToken)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    const data = (await res.json().catch(() => ({}))) as {
      profile_pic?: string;
      error?: { message?: string };
    };
    if (!res.ok || !data.profile_pic) {
      return {
        ok: false,
        reason: data.error?.message || "instagram profile_pic missing",
      };
    }

    const binary = await fetchBinary(data.profile_pic);
    if (!binary) return { ok: false, reason: "instagram download failed" };

    cacheSet(cacheKey, binary.bytes, binary.contentType);
    return { ok: true, ...binary };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "instagram avatar error",
    };
  }
}

/**
 * WhatsApp Cloud API (WABA) does not expose contact profile pictures.
 * Kept as an explicit no-op so callers can treat all channels uniformly.
 */
export async function fetchWhatsAppAvatar(
  _platformUserId: string
): Promise<AvatarFetchResult> {
  return { ok: false, reason: "whatsapp cloud api has no contact avatar" };
}

function isSafeRemoteAvatarUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }
  // Block obvious private / link-local IPv4 literals.
  if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) {
    return false;
  }
  return true;
}

async function fetchRemoteAvatar(url: string): Promise<AvatarFetchResult> {
  if (!isSafeRemoteAvatarUrl(url) || !(await isPublicHttpsUrl(url))) {
    return { ok: false, reason: "remote avatar url not allowed" };
  }
  try {
    const res = await fetchPublicHttps(url, {
      signal: AbortSignal.timeout(12_000),
    });
    if (!res) return { ok: false, reason: "remote avatar url not allowed" };
    if (!res.ok) return { ok: false, reason: "remote avatar http error" };
    const contentType = (res.headers.get("content-type") || "image/jpeg")
      .split(";")[0]
      .trim();
    if (!contentType.startsWith("image/")) {
      return { ok: false, reason: "remote avatar not image" };
    }
    const ab = await res.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > 5_000_000) {
      return { ok: false, reason: "remote avatar too large" };
    }
    return { ok: true, bytes: Buffer.from(ab), contentType };
  } catch {
    return { ok: false, reason: "remote avatar fetch failed" };
  }
}

export async function fetchChannelAvatar(params: {
  channel: AgentChannel;
  platformUserId: string | null;
  externalUserId: string;
  platformMeta?: unknown;
}): Promise<AvatarFetchResult> {
  if (params.channel === "wazzup") {
    const meta = parseWazzupPlatformMeta(params.platformMeta);
    if (meta?.avatarUri) {
      return fetchRemoteAvatar(meta.avatarUri);
    }
    return { ok: false, reason: "wazzup avatar missing" };
  }

  const recipient =
    params.platformUserId?.trim() ||
    (params.channel === "telegram" || params.channel === "test"
      ? params.externalUserId
      : null);

  if (!recipient) return { ok: false, reason: "no platform user id" };

  switch (params.channel) {
    case "telegram":
      return fetchTelegramAvatar(recipient);
    case "instagram":
      return fetchInstagramAvatar(recipient);
    case "whatsapp":
      return fetchWhatsAppAvatar(recipient);
    case "threads":
      return { ok: false, reason: "threads avatar via webhook profile only" };
    case "test":
    default:
      return { ok: false, reason: "test channel has no avatar" };
  }
}
