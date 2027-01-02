/** Светлая тема раздела рекламы. По умолчанию тёмная, у остальных разделов своя настройка. */
export const ADS_THEME_COOKIE = "maydi_ads_theme";

export const adsThemeClass = (value: string | undefined) => (value === "light" ? "mads--light" : "");
