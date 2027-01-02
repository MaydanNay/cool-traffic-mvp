/**
 * Состав платформы на сервере клиента:
 * - CLIENT_PRODUCTS="ads,analytics" — ограничение по пакетам продуктов;
 * - CLIENT_MODULES="sales_ai_audit" — точечное ограничение по отдельным модулям.
 * Если обе переменные пусты: ограничений нет, платформа работает как раньше.
 * Выключенный здесь продукт или модуль нельзя включить в «Модулях и доступах».
 */

export const CLIENT_PRODUCT_KEYS = ["sales", "team", "ads", "analytics", "reputation", "audio"] as const;
export type ClientProduct = (typeof CLIENT_PRODUCT_KEYS)[number];

const MODULE_PRODUCT: Record<string, ClientProduct> = {
  crm_core: "sales",
  ai_consultant: "sales",
  sales_ai_audit: "sales",
  ai_voice_sales: "sales",
  team_management: "team",
  telegram_task_tracker: "team",
  google_calendar_sync: "team",
  ads_control: "ads",
  cool_traffic_bridge: "ads",
  capi_analytics: "analytics",
  capi_sync: "analytics",
  ai_reputation: "reputation",
  ai_audio_analysis: "audio",
};

/** Допустимые ключи модулей для CLIENT_MODULES (strict allow-list). */
export const KNOWN_CLIENT_MODULES = [
  ...Object.keys(MODULE_PRODUCT),
  "autopost",
  "whatsapp_ai",
  "instagram_ai",
  "instagram_comments",
  "amocrm_sync",
  "bitrix24_sync",
  "web_lead_webhook",
  "lead_capture",
] as const;

const KNOWN_CLIENT_MODULE_SET = new Set<string>(KNOWN_CLIENT_MODULES);

/** Пресеты пакетов для согласованности с установщиком deploy/client/. */
export const CLIENT_PRESETS: Record<
  "sales" | "ads" | "team" | "reputation" | "audio" | "full",
  { products: readonly ClientProduct[]; modules: readonly string[] }
> = {
  sales: {
    products: ["sales"],
    modules: ["crm_core", "ai_consultant", "sales_ai_audit"],
  },
  ads: {
    products: ["ads", "analytics"],
    modules: ["ads_control", "capi_analytics", "cool_traffic_bridge", "capi_sync"],
  },
  team: {
    products: ["team"],
    modules: ["team_management", "telegram_task_tracker", "google_calendar_sync"],
  },
  reputation: {
    products: ["reputation"],
    modules: ["ai_reputation"],
  },
  audio: {
    products: ["audio"],
    modules: ["ai_audio_analysis"],
  },
  full: {
    products: CLIENT_PRODUCT_KEYS,
    modules: Object.keys(MODULE_PRODUCT),
  },
};

function readExplicitClientProducts(): ClientProduct[] | null {
  const raw = (process.env.CLIENT_PRODUCTS || "").trim();
  if (!raw) return null;
  const names = raw.split(",").map((part) => part.trim().toLowerCase());
  return CLIENT_PRODUCT_KEYS.filter((key) => names.includes(key));
}

/**
 * null: CLIENT_MODULES не задан.
 * Если переменная задана, но все значения — опечатки, возвращает [] (fail-closed).
 */
export function getClientModules(): string[] | null {
  const raw = (process.env.CLIENT_MODULES || "").trim();
  if (!raw) return null;
  const requested = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  const valid = new Set<string>();
  for (const key of requested) {
    if (KNOWN_CLIENT_MODULE_SET.has(key)) valid.add(key);
  }
  return Array.from(valid);
}

/** null: список не задан. Опечатка в названии продукт не включает. */
export function getClientProducts(): ClientProduct[] | null {
  const explicitProducts = readExplicitClientProducts();
  const explicitModules = getClientModules();
  if (explicitProducts === null && explicitModules === null) return null;
  if (explicitModules === null) return explicitProducts;

  const derivedSet = new Set<ClientProduct>();
  for (const moduleKey of explicitModules) {
    const product = MODULE_PRODUCT[moduleKey];
    if (product) derivedSet.add(product);
  }
  const derivedProducts = CLIENT_PRODUCT_KEYS.filter((key) => derivedSet.has(key));
  if (explicitProducts === null) return derivedProducts;
  return explicitProducts.filter((key) => derivedSet.has(key));
}

export function isModuleAllowedByClient(moduleKey: string): boolean {
  const normalized = moduleKey.trim().toLowerCase();
  const explicitModules = getClientModules();
  const products = getClientProducts();
  const product = MODULE_PRODUCT[normalized];

  if (explicitModules !== null) {
    // Если CLIENT_MODULES задан, но в нём были только опечатки — закрываем всё (fail-closed).
    if (explicitModules.length === 0) return false;
    // Независимые интеграции (amocrm_sync, bitrix24_sync, web_lead_webhook и т.д.)
    // не привязаны к продукту и остаются доступными при валидном CLIENT_MODULES.
    if (!product) return true;
    return explicitModules.includes(normalized) && (!products || products.includes(product));
  }

  return !products || !product || products.includes(product);
}

/** true, когда на сервере подключён один продукт (или только связка ads+analytics). */
export function isSingleProductClient(): boolean {
  const products = getClientProducts();
  if (!products || products.length === 0) return false;
  return (
    products.length === 1 || products.every((p) => p === "ads" || p === "analytics")
  );
}
