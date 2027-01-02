import { getClientProducts, isSingleProductClient } from "@/lib/client-products";

/**
 * Определение бренда интерфейса по домену запроса (Host / X-Forwarded-Host).
 * На доменах `*.ai-pro-school.kz` показывается бренд AI Pro School,
 * на остальных доменах (включая `*.maydi.net`) — бренд maydi.
 */

export type BrandAccent = "orange" | "blue";

export type BrandConfig = {
  /** client: платформа на сервере клиента, название и цвет из CLIENT_BRAND_* */
  key: "aipro" | "maydi" | "client";
  name: string;
  shortMark: string;
  footerText: string;
  pageTitle: string;
  emailPlaceholder: string;
  monochrome?: boolean;
  defaultHome?: string;
  accent?: BrandAccent;
  /** Адрес картинки логотипа. Без неё название выводится текстом. */
  logo?: string;
};

export const MAYDI_BRAND: BrandConfig = {
  key: "maydi",
  name: "maydi",
  shortMark: "M",
  footerText: "maydi · Автоматизация продаж и маркетинга",
  pageTitle: "maydi — Платформа автоматизации",
  emailPlaceholder: "name@company.kz",
};

export const TARGET_BRAND: BrandConfig = {
  key: "maydi",
  name: "maydi",
  shortMark: "M",
  footerText: "maydi · Управление рекламой и аналитика",
  pageTitle: "maydi Target — Управление рекламой",
  emailPlaceholder: "name@company.kz",
  monochrome: true,
};

export const TRAFFIC_BRAND: BrandConfig = {
  key: "client",
  name: "Cool Traffic",
  shortMark: "CT",
  footerText: "Cool Traffic · Управление рекламой и аналитика",
  pageTitle: "Cool Traffic — Управление рекламой",
  emailPlaceholder: "name@cooltraffic.kz",
  accent: "blue",
  defaultHome: "/ads",
};

export const REVIEWS_BRAND: BrandConfig = {
  key: "maydi",
  name: "maydi",
  shortMark: "M",
  footerText: "maydi · AI-репутация и отзывы на картах",
  pageTitle: "maydi — AI-репутация",
  emailPlaceholder: "name@company.kz",
  defaultHome: "/reputation",
};

export const AIPRO_BRAND: BrandConfig = {
  key: "aipro",
  name: "AI Pro School",
  shortMark: "AI",
  footerText: "AI Pro School · Отдел продаж и CRM",
  pageTitle: "AI Pro School — Отдел продаж",
  emailPlaceholder: "name@ai-pro-school.kz",
};

/**
 * Бренд клиента из настроек сервера: CLIENT_BRAND_NAME, CLIENT_BRAND_COLOR, CLIENT_BRAND_LOGO.
 * Сервер целиком принадлежит клиенту, поэтому бренд один на все его домены.
 */
export function getClientBrand(): BrandConfig | null {
  const name = (process.env.CLIENT_BRAND_NAME || "").trim().slice(0, 40);
  if (!name) return null;
  const products = getClientProducts();
  const singleProduct = isSingleProductClient();
  const adsOnly = products !== null && products.length > 0 && products.every((p) => p === "ads" || p === "analytics");
  const logo = (process.env.CLIENT_BRAND_LOGO || "").trim();
  const pageTitle = adsOnly
    ? `${name} — Управление рекламой`
    : products?.length === 1 && products[0] === "reputation"
      ? `${name} — AI-репутация`
      : name;
  return {
    key: "client",
    name,
    shortMark: name[0].toUpperCase(),
    footerText: name,
    pageTitle,
    emailPlaceholder: "name@company.kz",
    accent: (process.env.CLIENT_BRAND_COLOR || "").trim().toLowerCase() === "blue" ? "blue" : "orange",
    logo: /^(https:\/\/|\/(?!\/))/.test(logo) ? logo : undefined,
    monochrome: adsOnly || undefined,
    defaultHome: singleProduct ? "/" : undefined, // корень сам открывает подключённый раздел
  };
}

/** Куда ведёт логотип: у клиента только с рекламой страницы выбора продукта нет. */
export const brandHome = (brand: BrandConfig) =>
  brand.key === "client" && brand.defaultHome ? brand.defaultHome : "/?hub=1";

/**
 * Возвращает конфигурацию бренда по заголовку Host или X-Forwarded-Host.
 */
export function resolveBrandForHost(host: string | null | undefined): BrandConfig {
  const client = getClientBrand();
  if (client) return client;
  if (!host) return MAYDI_BRAND;
  const firstHost = host.split(",")[0] ?? "";
  const hostname = firstHost.trim().split(":")[0]?.toLowerCase() ?? "";
  if (hostname === "ai-pro-school.kz" || hostname.endsWith(".ai-pro-school.kz")) {
    return AIPRO_BRAND;
  }
  if (hostname === "target.maydi.net") {
    return TARGET_BRAND;
  }
  if (hostname === "traffic.maydi.net") {
    return TRAFFIC_BRAND;
  }
  if (hostname === "reviews.maydi.net") {
    return REVIEWS_BRAND;
  }
  return MAYDI_BRAND;
}
