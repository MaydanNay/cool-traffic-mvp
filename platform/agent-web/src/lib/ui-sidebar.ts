/**
 * Утилиты сохранения состояния сворачивания левой панели меню (`AppSidebar`).
 * Состояние хранится в несекретной cookie `maydi_sidebar`, без localStorage и hydration mismatch.
 */

export const UI_SIDEBAR_COOKIE = "maydi_sidebar";
export const UI_SIDEBAR_EVENT = "maydi-sidebar-change";

const ONE_YEAR_SECONDS = 31536000;

/**
 * Приводит произвольное значение cookie к булеву состоянию «свёрнуто».
 */
export function parseSidebarCollapsed(raw: string | null | undefined): boolean {
  return raw?.trim() === "collapsed";
}

/**
 * Извлекает состояние сворачивания меню из строки cookie.
 */
export function readSidebarCollapsedFromCookieString(cookieStr: string): boolean {
  if (!cookieStr) return false;
  const parts = cookieStr.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === UI_SIDEBAR_COOKIE) {
      const value = part.slice(eqIndex + 1).trim();
      return parseSidebarCollapsed(value);
    }
  }
  return false;
}

/**
 * Формирует строку cookie для сохранения состояния меню на год.
 */
export function buildSidebarCookie(collapsed: boolean, isHttps: boolean): string {
  const value = collapsed ? "collapsed" : "expanded";
  return `${UI_SIDEBAR_COOKIE}=${value}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${
    isHttps ? "; Secure" : ""
  }`;
}

/**
 * Возвращает текущее состояние сворачивания меню на клиенте.
 */
export function getClientSidebarCollapsed(): boolean {
  if (typeof document === "undefined") return false;
  return readSidebarCollapsedFromCookieString(document.cookie);
}

/**
 * Сохраняет состояние сворачивания меню в cookie и уведомляет подписчиков.
 */
export function saveClientSidebarCollapsed(collapsed: boolean): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  document.cookie = buildSidebarCookie(
    collapsed,
    window.location.protocol === "https:"
  );
  window.dispatchEvent(
    new CustomEvent<boolean>(UI_SIDEBAR_EVENT, { detail: collapsed })
  );
}
