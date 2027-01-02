import crypto from "crypto";

export type TelegramUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
};

const DEFAULT_INIT_DATA_MAX_AGE_SEC = 86_400;

export function parseTelegramUser(initData: string): TelegramUser | null {
  try {
    const userJson = new URLSearchParams(initData).get("user");
    if (!userJson) return null;
    return JSON.parse(userJson) as TelegramUser;
  } catch {
    return null;
  }
}

export function isInitDataFresh(
  initData: string,
  maxAgeSec = DEFAULT_INIT_DATA_MAX_AGE_SEC
): boolean {
  const authDate = new URLSearchParams(initData).get("auth_date");
  if (!authDate) return false;

  const timestamp = Number(authDate);
  if (!Number.isFinite(timestamp)) return false;

  const nowSec = Math.floor(Date.now() / 1000);
  return nowSec - timestamp >= 0 && nowSec - timestamp <= maxAgeSec;
}

export function validateTelegramInitData(initData: string, botToken: string): boolean {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return false;

  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const calculatedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");

  if (hash.length !== calculatedHash.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(calculatedHash))) return false;

  return isInitDataFresh(initData);
}

export function displayNameFromTelegramUser(user: TelegramUser | null | undefined): string {
  if (!user) return "";
  const parts = [user.first_name, user.last_name].filter(Boolean);
  return parts.join(" ").trim();
}

/** Test helper — builds signed initData for a bot token. */
export function buildInitDataForTests(
  botToken: string,
  fields: Record<string, string>
): string {
  const params = new URLSearchParams(fields);
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
  params.set("hash", hash);
  return params.toString();
}
