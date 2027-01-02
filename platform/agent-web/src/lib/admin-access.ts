/** Shared admin allowlist for CRM mini-app API and admin bot. */

export function getAdminTelegramIds(): Set<number> {
  const raw = process.env.CRM_ADMIN_TELEGRAM_IDS ?? "";
  return new Set(
    raw
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((id) => Number.isFinite(id) && id > 0)
  );
}

export function getAdminTelegramUsernames(): Set<string> {
  const raw = process.env.CRM_ADMIN_TELEGRAM_USERNAMES ?? "";
  return new Set(
    raw
      .split(",")
      .map((part) => part.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean)
  );
}

export function isAdminAllowlistConfigured(): boolean {
  return getAdminTelegramIds().size > 0 || getAdminTelegramUsernames().size > 0;
}

export function isAdminTelegramUser(
  user: { id: number; username?: string } | null | undefined
): boolean {
  if (!user?.id) return false;

  const allowedIds = getAdminTelegramIds();
  const allowedUsernames = getAdminTelegramUsernames();

  if (allowedIds.size === 0 && allowedUsernames.size === 0) {
    return process.env.NODE_ENV !== "production";
  }

  if (allowedIds.has(user.id)) return true;

  const username = user.username?.trim().toLowerCase();
  return Boolean(username && allowedUsernames.has(username));
}
