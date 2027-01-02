import { hydrateMetaChannelCreds } from "@/lib/meta-channel-creds";
import { fetchPublicHttps } from "@/lib/safe-remote-url";
import { prisma } from "@/lib/prisma";
import { getTelegramBotToken } from "@/lib/telegram-channel";
import { getWhatsAppConfig } from "@/lib/whatsapp";

const MAX_IMAGE_BYTES = 5_000_000;
const MAX_AUDIO_BYTES = 20_000_000;
/** Generic documents (docx, zip, …) re-fetched for AdminInbox download. */
const MAX_FILE_BYTES = 20_000_000;
/** Keyword auto-reply files stored in AgentKeyword.fileData. */
const MAX_KEYWORD_FILE_BYTES = 12_000_000;

export type InboxAttachmentMeta = {
  name?: string;
  kind?: string;
  mimeType?: string;
  source?: string;
  sourceRef?: string;
};

export type LoadedInboxMedia = {
  bytes: Buffer;
  contentType: string;
  filename: string;
};

function guessMime(filePath: string, bytes?: Buffer): string {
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
  if (
    bytes &&
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".ogg") || lower.endsWith(".oga") || lower.endsWith(".opus")) {
    return "audio/ogg";
  }
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".m4a") || lower.endsWith(".mp4")) return "audio/mp4";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".webm")) return "audio/webm";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx")) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  if (lower.endsWith(".doc")) return "application/msword";
  if (lower.endsWith(".xlsx")) {
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  }
  if (lower.endsWith(".pptx")) {
    return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  }
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".txt")) return "text/plain";
  return "application/octet-stream";
}

function isInboxImageMime(mime: string | undefined): boolean {
  const m = (mime || "").toLowerCase();
  return m.startsWith("image/");
}

export function isInboxAudioMime(mime: string | undefined, name?: string): boolean {
  const m = (mime || "").toLowerCase();
  if (m.startsWith("audio/") || m === "application/ogg") return true;
  const n = (name || "").toLowerCase();
  if (/audioclip|voice[_-]?note/i.test(n)) return true;
  if (/\.(ogg|oga|opus|mp3|m4a|wav|webm)$/i.test(n)) return true;
  return false;
}

export function safeInboxFilename(name: string | undefined, fallback: string): string {
  const raw = (name || fallback).trim() || fallback;
  return raw.replace(/[^\w.\-()+ ]+/g, "_").slice(0, 180);
}

export function readInboxAttachmentMeta(
  meta: unknown,
  index: number
): InboxAttachmentMeta | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const rec = meta as Record<string, unknown>;
  const attachments = rec.attachments;
  if (Array.isArray(attachments) && index >= 0 && index < attachments.length) {
    const row = attachments[index];
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    return row as InboxAttachmentMeta;
  }
  // Legacy keyword replies: fileName + keywordId, no attachments[].
  if (
    index === 0 &&
    typeof rec.keywordId === "string" &&
    rec.keywordId.trim() &&
    typeof rec.fileName === "string" &&
    rec.fileName.trim()
  ) {
    return {
      name: rec.fileName.trim(),
      kind: "file",
      source: "keyword",
      sourceRef: rec.keywordId.trim(),
    };
  }
  return null;
}

async function fetchHttpsMedia(
  url: string,
  maxBytes: number,
  headers?: HeadersInit
): Promise<{ bytes: Buffer; contentType: string | null } | null> {
  if (!/^https:\/\//i.test(url)) return null;
  const binaryRes = await fetchPublicHttps(url, {
    signal: AbortSignal.timeout(25_000),
    headers: { Accept: "audio/*,image/*,*/*", ...(headers || {}) },
  });
  if (!binaryRes || !binaryRes.ok) return null;
  const ab = await binaryRes.arrayBuffer();
  if (!ab.byteLength || ab.byteLength > maxBytes) return null;
  return {
    bytes: Buffer.from(ab),
    contentType: binaryRes.headers.get("content-type")?.split(";")[0]?.trim() || null,
  };
}

function normalizeAudioContentType(contentType: string, filename: string): string {
  if (isInboxAudioMime(contentType, filename) && contentType.startsWith("video/")) {
    return "audio/mp4";
  }
  return contentType;
}

/** Download inbox attachment bytes from Telegram / Instagram / WhatsApp / Wazzup. */
export async function loadInboxAttachmentMedia(
  attachment: InboxAttachmentMeta
): Promise<
  | { ok: true; media: LoadedInboxMedia }
  | { ok: false; status: number; error: string }
> {
  if (!attachment.sourceRef) {
    return { ok: false, status: 404, error: "No media" };
  }

  const source = (attachment.source || "telegram").toLowerCase();
  const wantAudio = isInboxAudioMime(attachment.mimeType, attachment.name);
  const wantImage = isInboxImageMime(attachment.mimeType);
  const maxBytes = wantAudio
    ? MAX_AUDIO_BYTES
    : wantImage
      ? MAX_IMAGE_BYTES
      : MAX_FILE_BYTES;

  try {
    if (source === "keyword") {
      const keywordId = attachment.sourceRef.trim();
      const row = await prisma.agentKeyword.findUnique({
        where: { id: keywordId },
        select: { fileName: true, fileMimeType: true, fileData: true, fileSize: true },
      });
      if (!row?.fileData?.length || !row.fileName) {
        return { ok: false, status: 404, error: "Keyword file missing" };
      }
      if (row.fileData.length > MAX_KEYWORD_FILE_BYTES) {
        return { ok: false, status: 413, error: "Keyword file too large" };
      }
      const bytes = Buffer.from(row.fileData);
      const filename = safeInboxFilename(attachment.name || row.fileName, "keyword-file");
      return {
        ok: true,
        media: {
          bytes,
          contentType: row.fileMimeType || attachment.mimeType || "application/octet-stream",
          filename,
        },
      };
    }

    if (source === "instagram" || source === "wazzup") {
      const fetched = await fetchHttpsMedia(attachment.sourceRef, maxBytes);
      if (!fetched) {
        return { ok: false, status: 502, error: `${source} CDN download failed` };
      }
      const headerType = fetched.contentType || "";
      const lowerHeader = headerType.toLowerCase();
      if (
        lowerHeader.startsWith("text/html") ||
        lowerHeader.startsWith("application/json")
      ) {
        return { ok: false, status: 404, error: "Media deleted or unavailable" };
      }
      const rawType =
        (attachment.mimeType && attachment.mimeType !== "application/octet-stream"
          ? attachment.mimeType
          : null) ||
        (headerType && headerType !== "application/octet-stream" ? headerType : null) ||
        guessMime(attachment.name || attachment.sourceRef, fetched.bytes) ||
        "application/octet-stream";
      const filename = safeInboxFilename(attachment.name, `${source}-file`);
      return {
        ok: true,
        media: {
          bytes: fetched.bytes,
          contentType: normalizeAudioContentType(rawType, filename),
          filename,
        },
      };
    }

    if (source === "whatsapp") {
      await hydrateMetaChannelCreds();
      const cfg = getWhatsAppConfig();
      if (!cfg.accessToken) {
        return { ok: false, status: 503, error: "WhatsApp token missing" };
      }
      const mediaId = attachment.sourceRef.trim();
      const metaRes = await fetch(
        `https://graph.facebook.com/${cfg.apiVersion}/${encodeURIComponent(mediaId)}`,
        {
          headers: { Authorization: `Bearer ${cfg.accessToken}` },
          signal: AbortSignal.timeout(15_000),
        }
      );
      const meta = (await metaRes.json().catch(() => ({}))) as {
        url?: string;
        mime_type?: string;
        error?: { message?: string };
      };
      if (!metaRes.ok || !meta.url) {
        return {
          ok: false,
          status: 502,
          error: meta.error?.message || "WhatsApp media lookup failed",
        };
      }
      const fetched = await fetchHttpsMedia(meta.url, maxBytes, {
        Authorization: `Bearer ${cfg.accessToken}`,
      });
      if (!fetched) {
        return { ok: false, status: 502, error: "WhatsApp media download failed" };
      }
      const filename = safeInboxFilename(attachment.name, "whatsapp-audio");
      const rawType =
        attachment.mimeType || meta.mime_type || fetched.contentType || "audio/ogg";
      return {
        ok: true,
        media: {
          bytes: fetched.bytes,
          contentType: normalizeAudioContentType(rawType, filename),
          filename,
        },
      };
    }

    if (source !== "telegram") {
      return { ok: false, status: 404, error: "Unsupported media source" };
    }

    await hydrateMetaChannelCreds();
    const token = getTelegramBotToken();
    if (!token) {
      return { ok: false, status: 503, error: "Bot token missing" };
    }

    const fileRes = await fetch(
      `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(attachment.sourceRef)}`,
      { signal: AbortSignal.timeout(12_000) }
    );
    const fileData = (await fileRes.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { file_path?: string };
    };
    const filePath = fileData.result?.file_path;
    if (!fileData.ok || !filePath) {
      return { ok: false, status: 502, error: "getFile failed" };
    }

    const binaryRes = await fetch(
      `https://api.telegram.org/file/bot${token}/${filePath}`,
      { signal: AbortSignal.timeout(25_000) }
    );
    if (!binaryRes.ok) {
      return { ok: false, status: 502, error: "download failed" };
    }
    const ab = await binaryRes.arrayBuffer();
    if (!ab.byteLength || ab.byteLength > maxBytes) {
      return { ok: false, status: 413, error: "file too large" };
    }

    const bytes = Buffer.from(ab);
    const filename = safeInboxFilename(attachment.name, "telegram-file");
    const rawType =
      (attachment.mimeType && attachment.mimeType !== "application/octet-stream"
        ? attachment.mimeType
        : null) ||
      guessMime(attachment.name || filePath, bytes) ||
      "application/octet-stream";

    return {
      ok: true,
      media: {
        bytes,
        contentType: normalizeAudioContentType(rawType, filename),
        filename,
      },
    };
  } catch (error) {
    console.error("[inbox-media] download failed", source, error);
    return { ok: false, status: 502, error: "download error" };
  }
}
