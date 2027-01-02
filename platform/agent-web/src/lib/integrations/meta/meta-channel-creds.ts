import { AGENT_SETTINGS_ID } from "@/lib/agent-settings-defaults";
import { prisma } from "@/lib/prisma";

export type InstagramCredsStored = {
  appId?: string;
  appSecret?: string;
  pageId?: string;
  pageAccessToken?: string;
  businessAccountId?: string;
  verifyToken?: string;
  apiVersion?: string;
};

export type WhatsAppCredsStored = {
  appSecret?: string;
  accessToken?: string;
  phoneNumberId?: string;
  businessAccountId?: string;
  verifyToken?: string;
  apiVersion?: string;
};

export type TelegramCredsStored = {
  botToken?: string;
};

export type ThreadsCredsStored = {
  appId?: string;
  appSecret?: string;
  accessToken?: string;
  threadsUserId?: string;
  verifyToken?: string;
  apiVersion?: string;
};

let igCache: InstagramCredsStored = {};
let waCache: WhatsAppCredsStored = {};
let tgCache: TelegramCredsStored = {};
let thCache: ThreadsCredsStored = {};
let hydratedAt = 0;
const TTL_MS = 15_000;

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const t = value.trim();
  return t || undefined;
}

export function parseInstagramCreds(value: unknown): InstagramCredsStored {
  if (!value || typeof value !== "object") return {};
  const row = value as Record<string, unknown>;
  return {
    appId: asTrimmedString(row.appId),
    appSecret: asTrimmedString(row.appSecret),
    pageId: asTrimmedString(row.pageId),
    pageAccessToken: asTrimmedString(row.pageAccessToken),
    businessAccountId: asTrimmedString(row.businessAccountId),
    verifyToken: asTrimmedString(row.verifyToken),
    apiVersion: asTrimmedString(row.apiVersion),
  };
}

export function parseWhatsAppCreds(value: unknown): WhatsAppCredsStored {
  if (!value || typeof value !== "object") return {};
  const row = value as Record<string, unknown>;
  return {
    appSecret: asTrimmedString(row.appSecret),
    accessToken: asTrimmedString(row.accessToken),
    phoneNumberId: asTrimmedString(row.phoneNumberId),
    businessAccountId: asTrimmedString(row.businessAccountId),
    verifyToken: asTrimmedString(row.verifyToken),
    apiVersion: asTrimmedString(row.apiVersion),
  };
}

export function parseTelegramCreds(value: unknown): TelegramCredsStored {
  if (!value || typeof value !== "object") return {};
  const row = value as Record<string, unknown>;
  return {
    botToken: asTrimmedString(row.botToken),
  };
}

export function parseThreadsCreds(value: unknown): ThreadsCredsStored {
  if (!value || typeof value !== "object") return {};
  const row = value as Record<string, unknown>;
  return {
    appId: asTrimmedString(row.appId),
    appSecret: asTrimmedString(row.appSecret),
    accessToken: asTrimmedString(row.accessToken),
    threadsUserId: asTrimmedString(row.threadsUserId),
    verifyToken: asTrimmedString(row.verifyToken),
    apiVersion: asTrimmedString(row.apiVersion),
  };
}

export function applyMetaCredsFromSettings(row: {
  instagramCreds?: unknown;
  whatsappCreds?: unknown;
  telegramCreds?: unknown;
  threadsCreds?: unknown;
} | null | undefined) {
  igCache = parseInstagramCreds(row?.instagramCreds);
  waCache = parseWhatsAppCreds(row?.whatsappCreds);
  tgCache = parseTelegramCreds(row?.telegramCreds);
  thCache = parseThreadsCreds(row?.threadsCreds);
  hydratedAt = Date.now();
}

export function getCachedInstagramCreds(): InstagramCredsStored {
  return igCache;
}

export function getCachedWhatsAppCreds(): WhatsAppCredsStored {
  return waCache;
}

export function getCachedTelegramCreds(): TelegramCredsStored {
  return tgCache;
}

export function getCachedThreadsCreds(): ThreadsCredsStored {
  return thCache;
}

/** Load/refresh DB credentials into process cache (used by sync getConfig helpers). */
export async function hydrateMetaChannelCreds(force = false): Promise<void> {
  if (!force && hydratedAt && Date.now() - hydratedAt < TTL_MS) return;
  const row = await prisma.agentSettings.findUnique({
    where: { id: AGENT_SETTINGS_ID },
    select: {
      instagramCreds: true,
      whatsappCreds: true,
      telegramCreds: true,
      threadsCreds: true,
    },
  });
  applyMetaCredsFromSettings(row);
}

export function mergeCredValue(dbValue: string | undefined, envValue: string): string {
  return (dbValue?.trim() || envValue || "").trim();
}

/** Hard cap so a compromised/abusive admin session cannot bloat JSONB. */
export const META_CRED_MAX_LEN = 2_048;

function sanitizeCredInput(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null; // empty = keep existing
  if (trimmed.length > META_CRED_MAX_LEN) return null;
  // Block accidental control chars / binary paste.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(trimmed)) return null;
  return trimmed;
}

export function mergeInstagramCredPatch(
  current: InstagramCredsStored,
  patch: Record<string, unknown>
): InstagramCredsStored {
  const next = { ...current };
  const keys: (keyof InstagramCredsStored)[] = [
    "appId",
    "appSecret",
    "pageId",
    "pageAccessToken",
    "businessAccountId",
    "verifyToken",
    "apiVersion",
  ];
  for (const key of keys) {
    if (!(key in patch)) continue;
    const value = sanitizeCredInput(patch[key]);
    if (!value) continue;
    next[key] = value;
  }
  return next;
}

export function mergeWhatsAppCredPatch(
  current: WhatsAppCredsStored,
  patch: Record<string, unknown>
): WhatsAppCredsStored {
  const next = { ...current };
  const keys: (keyof WhatsAppCredsStored)[] = [
    "appSecret",
    "accessToken",
    "phoneNumberId",
    "businessAccountId",
    "verifyToken",
    "apiVersion",
  ];
  for (const key of keys) {
    if (!(key in patch)) continue;
    const value = sanitizeCredInput(patch[key]);
    if (!value) continue;
    next[key] = value;
  }
  return next;
}

export function mergeTelegramCredPatch(
  current: TelegramCredsStored,
  patch: Record<string, unknown>
): TelegramCredsStored {
  const next = { ...current };
  if ("botToken" in patch) {
    const value = sanitizeCredInput(patch.botToken);
    if (value) next.botToken = value;
  }
  return next;
}

export function mergeThreadsCredPatch(
  current: ThreadsCredsStored,
  patch: Record<string, unknown>
): ThreadsCredsStored {
  const next = { ...current };
  const keys: (keyof ThreadsCredsStored)[] = [
    "appId",
    "appSecret",
    "accessToken",
    "threadsUserId",
    "verifyToken",
    "apiVersion",
  ];
  for (const key of keys) {
    if (!(key in patch)) continue;
    const value = sanitizeCredInput(patch[key]);
    if (!value) continue;
    next[key] = value;
  }
  return next;
}

export type MetaCredValidation =
  | { ok: true }
  | { ok: false; error: string };

/** Reject oversized secret fields with a clear API error (instead of silent skip). */
export function validateMetaCredPatch(patch: Record<string, unknown>): MetaCredValidation {
  for (const [key, raw] of Object.entries(patch)) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed.length > META_CRED_MAX_LEN) {
      return {
        ok: false,
        error: `Поле ${key} слишком длинное (макс. ${META_CRED_MAX_LEN} символов)`,
      };
    }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(trimmed)) {
      return { ok: false, error: `Поле ${key} содержит недопустимые символы` };
    }
  }
  return { ok: true };
}
