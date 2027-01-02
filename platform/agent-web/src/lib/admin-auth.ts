import {
  getAdminTelegramIds,
  isAdminAllowlistConfigured,
  isAdminTelegramUser,
} from "@/lib/admin-access";
import {
  AGENT_ADMIN_COOKIE,
  getCookieValue,
  isPasswordAuthConfigured,
  sessionSecretConfigured,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import { parseTelegramUser, validateTelegramInitData, type TelegramUser } from "@/lib/telegram";

export { getAdminTelegramIds } from "@/lib/admin-access";

export function isTelegramAdminAuthConfigured(): boolean {
  if (!process.env.ADMIN_BOT_TOKEN?.trim() || !sessionSecretConfigured()) return false;
  // Production requires an explicit allowlist; local may rely on isAdminTelegramUser() open mode.
  if (process.env.NODE_ENV === "production" && !isAdminAllowlistConfigured()) return false;
  return true;
}

/** Password console and/or Telegram Mini App admin entry. */
export function isAnyAdminAuthConfigured(): boolean {
  return isPasswordAuthConfigured() || isTelegramAdminAuthConfigured();
}

export function getInitDataFromRequest(request: Request): string {
  return request.headers.get("x-telegram-init-data") || "";
}

/**
 * Cookie session (browser / after Telegram login) or live Telegram initData header.
 */
export function authorizeAdminFromRequest(request: Request):
  | { ok: true; user?: TelegramUser }
  | { ok: false; status: number; error: string } {
  if (!isAnyAdminAuthConfigured()) {
    return { ok: false, status: 503, error: "Вход не настроен" };
  }

  const cookieToken = getCookieValue(request.headers.get("cookie"), AGENT_ADMIN_COOKIE);
  if (verifyPasswordSessionToken(cookieToken)) {
    return { ok: true };
  }

  const initData = getInitDataFromRequest(request);
  const botToken = process.env.ADMIN_BOT_TOKEN?.trim() || "";

  if (initData && botToken) {
    if (!validateTelegramInitData(initData, botToken)) {
      return { ok: false, status: 403, error: "Недействительная сессия Telegram" };
    }
    const user = parseTelegramUser(initData);
    if (!isAdminTelegramUser(user)) {
      return { ok: false, status: 403, error: "Доступ запрещён" };
    }
    return { ok: true, user: user ?? undefined };
  }

  return { ok: false, status: 403, error: "Требуется вход" };
}
