import { authorizeAdminFromRequest } from "@/lib/admin-auth";
import {
  AGENT_ADMIN_COOKIE,
  getCookieValue,
  telegramSessionEmail,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import { canConfigureConsole, findWorkspaceAccess, type WorkspaceAccess } from "@/lib/product-access";

/**
 * read: смотреть диалоги своего клиента; write: отвечать в них (не наблюдатель);
 * configure: каналы, база знаний и настройки AI. Они общие на весь сервер, поэтому только владельцу.
 */
export type ConsoleNeed = "read" | "write" | "configure";

export type ConsoleAuthResult =
  { ok: true; actor: WorkspaceAccess } | { ok: false; status: number; error: string };

/** Доступ к /api/admin: вход, роль и рабочее пространство. 401 только без входа, при нехватке прав 403. */
export async function authorizeConsole(request: Request, need: ConsoleNeed): Promise<ConsoleAuthResult> {
  const auth = authorizeAdminFromRequest(request);
  if (!auth.ok) {
    return { ok: false, status: auth.status === 403 ? 401 : auth.status, error: auth.error };
  }

  // Без cookie сюда проходит только Telegram из списка админов: права те же, что после входа через него
  const session = verifyPasswordSessionToken(
    getCookieValue(request.headers.get("cookie"), AGENT_ADMIN_COOKIE)
  ) ?? { email: telegramSessionEmail(), exp: 0, via: "telegram" as const };

  let actor: WorkspaceAccess | null;
  try {
    actor = await findWorkspaceAccess(session);
  } catch (error) {
    console.error("[console-auth] не удалось проверить роль", error);
    return { ok: false, status: 503, error: "Не удалось проверить доступ. Попробуйте ещё раз." };
  }

  if (!actor) return { ok: false, status: 403, error: "Нет доступа к этому разделу" };
  if (need === "write" && actor.role === "viewer") {
    return { ok: false, status: 403, error: "У вас доступ только для просмотра" };
  }
  if (need === "configure" && !canConfigureConsole(actor)) {
    return { ok: false, status: 403, error: "Это может только администратор сервера" };
  }
  return { ok: true, actor };
}
