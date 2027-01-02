import crypto from "node:crypto";
import { getAdminTelegramIds, isAdminTelegramUser } from "@/lib/admin-access";
import { getInitDataFromRequest } from "@/lib/admin-auth";
import {
  AGENT_ADMIN_COOKIE,
  getCookieValue,
  type PasswordSession,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import { parseTelegramUser, validateTelegramInitData } from "@/lib/telegram";

function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function getSuperadminEmails(): Set<string> {
  const raw = process.env.SUPERADMIN_EMAILS ?? "";
  return new Set(
    raw
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function getSuperadminTelegramIds(): Set<number> {
  const raw = process.env.SUPERADMIN_TELEGRAM_IDS ?? "";
  return new Set(
    raw
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((id) => Number.isFinite(id) && id > 0)
  );
}

export function getPlatformAdminApiKey(): string {
  return (
    process.env.PLATFORM_ADMIN_API_KEY?.trim() ||
    process.env.ADMIN_API_KEY?.trim() ||
    ""
  );
}

export function isPlatformAdminAuthConfigured(): boolean {
  return Boolean(
    getPlatformAdminApiKey() ||
      getSuperadminEmails().size > 0 ||
      getSuperadminTelegramIds().size > 0
  );
}

export function isPlatformAdminSession(session: PasswordSession | null | undefined): boolean {
  if (!session?.email) return false;
  // Telegram-сессия в cookie не содержит tgUserId, поэтому для Platform Admin
  // требуем либо password-сессию из SUPERADMIN_EMAILS, либо живой initData с SUPERADMIN_TELEGRAM_IDS.
  if (session.via === "telegram") {
    return false;
  }
  const allowed = getSuperadminEmails();
  return allowed.has(session.email.toLowerCase());
}

export type PlatformAdminAuthResult =
  | { ok: true; actor: string }
  | { ok: false; status: number; error: string };

/**
 * Строгая проверка Platform Admin (отдельно от обычного tenant admin).
 * Поддерживает X-Platform-Admin-Key / Authorization: Bearer или сессию из SUPERADMIN_EMAILS.
 */
export function authorizePlatformAdminFromRequest(request: Request): PlatformAdminAuthResult {
  if (!isPlatformAdminAuthConfigured()) {
    return {
      ok: false,
      status: 403,
      error: "Доступ Platform Admin не настроен (задайте SUPERADMIN_EMAILS или PLATFORM_ADMIN_API_KEY)",
    };
  }

  const configuredKey = getPlatformAdminApiKey();
  const headerKey =
    request.headers.get("x-platform-admin-key")?.trim() ||
    (request.headers.get("authorization")?.startsWith("Bearer ")
      ? request.headers.get("authorization")!.slice("Bearer ".length).trim()
      : "");

  if (configuredKey && headerKey) {
    if (timingSafeEqualString(headerKey, configuredKey)) {
      return { ok: true, actor: "platform-api-key" };
    }
    return { ok: false, status: 403, error: "Неверный ключ Platform Admin" };
  }

  const cookieToken = getCookieValue(request.headers.get("cookie"), AGENT_ADMIN_COOKIE);
  const session = verifyPasswordSessionToken(cookieToken);
  if (session) {
    if (isPlatformAdminSession(session)) {
      return { ok: true, actor: session.email };
    }
    return { ok: false, status: 403, error: "Доступ запрещён: требуется роль Platform Admin" };
  }

  const initData = getInitDataFromRequest(request);
  const botToken = process.env.ADMIN_BOT_TOKEN?.trim() || "";
  if (initData && botToken && validateTelegramInitData(initData, botToken)) {
    const user = parseTelegramUser(initData);
    if (user?.id && isAdminTelegramUser(user) && getSuperadminTelegramIds().has(user.id)) {
      return { ok: true, actor: `tg:${user.id}` };
    }
    return { ok: false, status: 403, error: "Доступ запрещён: требуется роль Platform Admin" };
  }

  return { ok: false, status: 403, error: "Требуется авторизация Platform Admin" };
}
