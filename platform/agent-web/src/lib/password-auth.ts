import crypto from "crypto";

export const AGENT_ADMIN_COOKIE = "agent_admin_session";

const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

export type PasswordSession = {
  email: string;
  exp: number;
  via?: "password" | "telegram";
};

const TELEGRAM_SESSION_EMAIL = "telegram-admin@local";

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function getConfiguredAdminEmail(): string {
  return normalizeEmail(
    process.env.AGENT_ADMIN_EMAIL?.trim() || process.env.CRM_ADMIN_EMAIL || ""
  );
}

export function getConfiguredAdminPassword(): string {
  return process.env.AGENT_ADMIN_PASSWORD || process.env.CRM_ADMIN_PASSWORD || "";
}

export function isPasswordAuthConfigured(): boolean {
  return Boolean(getConfiguredAdminEmail() && getConfiguredAdminPassword());
}

function sessionSecret(): string | null {
  const secret =
    process.env.AGENT_ADMIN_SESSION_SECRET?.trim() ||
    process.env.CRM_ADMIN_SESSION_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    "";
  return secret.length >= 16 ? secret : null;
}

export function sessionSecretConfigured(): boolean {
  return Boolean(sessionSecret());
}

function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function verifyAdminPassword(email: string, password: string): boolean {
  if (!isPasswordAuthConfigured()) return false;
  const expectedEmail = getConfiguredAdminEmail();
  const expectedPassword = getConfiguredAdminPassword();
  const emailOk = timingSafeEqualString(normalizeEmail(email), expectedEmail);
  const passwordOk = timingSafeEqualString(password, expectedPassword);
  return emailOk && passwordOk;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromB64url(input: string): Buffer {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  return Buffer.from(padded + pad, "base64");
}

function signPayload(payloadB64: string, secret: string): string {
  return b64url(crypto.createHmac("sha256", secret).update(payloadB64).digest());
}

export function createPasswordSessionToken(email: string, nowMs = Date.now()): string | null {
  const secret = sessionSecret();
  if (!secret) return null;

  const payload: PasswordSession = {
    email: normalizeEmail(email),
    exp: Math.floor(nowMs / 1000) + SESSION_TTL_SEC,
    via: "password",
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = signPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function telegramSessionEmail(): string {
  return getConfiguredAdminEmail() || TELEGRAM_SESSION_EMAIL;
}

/** Session for allowlisted Telegram Mini App admins (same cookie as password login). */
export function createTelegramSessionToken(nowMs = Date.now()): string | null {
  const secret = sessionSecret();
  if (!secret) return null;

  const payload: PasswordSession = {
    email: telegramSessionEmail(),
    exp: Math.floor(nowMs / 1000) + SESSION_TTL_SEC,
    via: "telegram",
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = signPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifyPasswordSessionToken(
  token: string | undefined | null,
  nowMs = Date.now()
): PasswordSession | null {
  if (!token) return null;
  const secret = sessionSecret();
  if (!secret) return null;

  const [payloadB64, sig] = token.split(".");
  if (!payloadB64 || !sig) return null;

  const expected = signPayload(payloadB64, secret);
  if (!timingSafeEqualString(sig, expected)) return null;

  try {
    const raw = JSON.parse(fromB64url(payloadB64).toString("utf8")) as PasswordSession;
    if (!raw?.email || typeof raw.exp !== "number") return null;
    if (raw.exp * 1000 <= nowMs) return null;

    if (raw.via === "telegram") {
      return {
        email: normalizeEmail(raw.email),
        exp: raw.exp,
        via: "telegram",
      };
    }

    if (normalizeEmail(raw.email) !== getConfiguredAdminEmail()) return null;
    return { email: normalizeEmail(raw.email), exp: raw.exp, via: "password" };
  } catch {
    return null;
  }
}

export function getCookieValue(cookieHeader: string | null | undefined, name: string): string {
  if (!cookieHeader) return "";
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName === name) {
      const raw = rest.join("=");
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return "";
}

export function adminSessionCookieOptions(maxAge = SESSION_TTL_SEC) {
  const secure = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    // Telegram WebView often needs SameSite=None + Secure in production.
    sameSite: (secure ? "none" : "lax") as "none" | "lax",
    secure,
    path: "/",
    maxAge,
  };
}
