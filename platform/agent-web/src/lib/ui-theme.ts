/**
 * Утилиты переключения светлой («День») и тёмной («Ночь») темы интерфейса.
 * Тема хранится в несекретной cookie `maydi_theme`, без localStorage и inline-скриптов.
 */

export type UiTheme = "light" | "dark";

export const UI_THEME_COOKIE = "maydi_theme";
export const UI_THEME_EVENT = "maydi-theme-change";

const ONE_YEAR_SECONDS = 31536000;

/**
 * Приводит произвольное значение к поддерживаемой теме.
 */
export function parseUiTheme(raw: string | null | undefined): UiTheme {
  return raw?.trim() === "dark" ? "dark" : "light";
}

/**
 * Извлекает сохранённую тему из строки cookie.
 */
export function readUiThemeFromCookieString(cookieStr: string): UiTheme {
  if (!cookieStr) return "light";
  const parts = cookieStr.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === UI_THEME_COOKIE) {
      const value = part.slice(eqIndex + 1).trim();
      return parseUiTheme(value);
    }
  }
  return "light";
}

/**
 * Формирует строку cookie для сохранения выбранной темы на год.
 */
export function buildUiThemeCookie(theme: UiTheme, isHttps: boolean): string {
  const safeTheme = parseUiTheme(theme);
  return `${UI_THEME_COOKIE}=${safeTheme}; Path=/; Max-Age=${ONE_YEAR_SECONDS}; SameSite=Lax${
    isHttps ? "; Secure" : ""
  }`;
}

/**
 * Возвращает текущую тему на клиенте из `data-theme` или cookie.
 */
export function getClientUiTheme(): UiTheme {
  if (typeof document === "undefined") return "light";
  const fromDataset = document.documentElement.dataset.theme;
  if (fromDataset === "dark" || fromDataset === "light") {
    return fromDataset;
  }
  return readUiThemeFromCookieString(document.cookie);
}

/**
 * Применяет тему к корневому элементу документа, сохраняет в cookie и уведомляет подписчиков.
 */
export function applyClientUiTheme(theme: UiTheme): void {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const safeTheme = parseUiTheme(theme);
  document.documentElement.dataset.theme = safeTheme;
  document.cookie = buildUiThemeCookie(safeTheme, window.location.protocol === "https:");
  window.dispatchEvent(new CustomEvent<UiTheme>(UI_THEME_EVENT, { detail: safeTheme }));
}
