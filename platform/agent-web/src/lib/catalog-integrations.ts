export type IntegrationId =
  | "whatsapp"
  | "instagram"
  | "telegram"
  | "wazzup"
  | "threads"
  | "linkedin"
  | "x"
  | "youtube"
  | "amocrm"
  | "bitrix24"
  | "sip"
  | "meta-ads"
  | "twogis"
  | "google-maps"
  | "yandex-maps"
  | "tilda"
  | "taplink"
  | "marquiz"
  | "google-calendar"
  | "google-sheets"
  | "google-drive"
  | "1c"
  | "email"
  | "webhook";

export type IntegrationGroupId = "messengers" | "crm" | "ads" | "workspace";

export type CatalogIntegration = {
  id: IntegrationId;
  label: string;
  shortLabel: string;
  group: IntegrationGroupId;
  /** Ключевые слова для поиска по каталогу (разговорные и альтернативные названия). */
  keywords: string[];
};

export const INTEGRATION_GROUPS: Array<{ id: IntegrationGroupId; title: string }> = [
  { id: "messengers", title: "Мессенджеры и соцсети" },
  { id: "crm", title: "CRM и телефония" },
  { id: "ads", title: "Реклама и карты" },
  { id: "workspace", title: "Сайты, документы и учёт" },
];

export const CATALOG_INTEGRATIONS: CatalogIntegration[] = [
  {
    id: "whatsapp",
    label: "WhatsApp",
    shortLabel: "WA",
    group: "messengers",
    keywords: ["ватсап", "вотсап", "вацап", "waba"],
  },
  {
    id: "instagram",
    label: "Instagram",
    shortLabel: "IG",
    group: "messengers",
    keywords: ["инста", "инстаграм"],
  },
  {
    id: "telegram",
    label: "Telegram",
    shortLabel: "TG",
    group: "messengers",
    keywords: ["телеграм", "телега", "тг", "tg"],
  },
  {
    id: "wazzup",
    label: "Wazzup",
    shortLabel: "WZ",
    group: "messengers",
    keywords: ["вазап", "wazzup24"],
  },
  {
    id: "threads",
    label: "Threads",
    shortLabel: "TH",
    group: "messengers",
    keywords: ["тредс", "meta threads"],
  },
  {
    id: "linkedin",
    label: "LinkedIn",
    shortLabel: "in",
    group: "messengers",
    keywords: ["линкедин", "линкдин"],
  },
  {
    id: "x",
    label: "X (Twitter)",
    shortLabel: "X",
    group: "messengers",
    keywords: ["twitter", "твиттер"],
  },
  {
    id: "youtube",
    label: "YouTube",
    shortLabel: "YT",
    group: "messengers",
    keywords: ["ютуб", "ютюб"],
  },
  {
    id: "amocrm",
    label: "amoCRM",
    shortLabel: "amo",
    group: "crm",
    keywords: ["амо", "амосрм", "амоцрм", "amo"],
  },
  {
    id: "bitrix24",
    label: "Битрикс24",
    shortLabel: "Б24",
    group: "crm",
    keywords: ["битрикс", "bitrix", "б24"],
  },
  {
    id: "sip",
    label: "IP-телефония / SIP",
    shortLabel: "SIP",
    group: "crm",
    keywords: ["телефония", "атс", "sipuni", "билайн", "livekit"],
  },
  {
    id: "meta-ads",
    label: "Meta Ads и CAPI",
    shortLabel: "Meta",
    group: "ads",
    keywords: ["таргет", "facebook", "fb", "capi", "pixel", "пиксель"],
  },
  {
    id: "twogis",
    label: "2ГИС",
    shortLabel: "2ГИС",
    group: "ads",
    keywords: ["2gis", "дубльгис"],
  },
  {
    id: "google-maps",
    label: "Google Maps",
    shortLabel: "GM",
    group: "ads",
    keywords: ["гугл карты"],
  },
  {
    id: "yandex-maps",
    label: "Яндекс Карты",
    shortLabel: "ЯК",
    group: "ads",
    keywords: ["яндекс", "yandex"],
  },
  {
    id: "tilda",
    label: "Tilda",
    shortLabel: "Tilda",
    group: "workspace",
    keywords: ["тильда"],
  },
  {
    id: "taplink",
    label: "Taplink",
    shortLabel: "TL",
    group: "workspace",
    keywords: ["таплинк"],
  },
  {
    id: "marquiz",
    label: "Marquiz",
    shortLabel: "MQ",
    group: "workspace",
    keywords: ["марквиз", "квиз"],
  },
  {
    id: "google-calendar",
    label: "Google Календарь",
    shortLabel: "GCal",
    group: "workspace",
    keywords: ["календарь", "google calendar"],
  },
  {
    id: "google-sheets",
    label: "Google Таблицы",
    shortLabel: "Sheets",
    group: "workspace",
    keywords: ["гугл таблицы", "google sheets", "excel", "эксель"],
  },
  {
    id: "google-drive",
    label: "Google Диск",
    shortLabel: "Drive",
    group: "workspace",
    keywords: ["диск", "google drive"],
  },
  {
    id: "1c",
    label: "1С",
    shortLabel: "1С",
    group: "workspace",
    keywords: ["1c", "1с"],
  },
  {
    id: "email",
    label: "Почта",
    shortLabel: "Mail",
    group: "workspace",
    keywords: ["email", "gmail", "imap", "smtp"],
  },
  {
    id: "webhook",
    label: "Webhook / API",
    shortLabel: "API",
    group: "workspace",
    keywords: ["вебхук", "api"],
  },
];

const INTEGRATION_MAP = new Map<IntegrationId, CatalogIntegration>(
  CATALOG_INTEGRATIONS.map((item) => [item.id, item])
);

/** Связь решений каталога с внешними сервисами. Хранится отдельно от service-catalog.ts. */
export const SERVICE_INTEGRATIONS: Record<string, IntegrationId[]> = {
  "crm-attribution": ["whatsapp", "instagram", "telegram", "meta-ads", "tilda", "google-calendar"],
  "ai-seller": ["whatsapp", "instagram", "telegram", "wazzup", "taplink", "marquiz"],
  "ai-voice-sales": ["sip", "meta-ads", "webhook"],
  "sales-ai-audit": ["whatsapp", "instagram", "telegram", "amocrm", "bitrix24"],
  "sales-call-audit": ["sip", "amocrm", "bitrix24", "telegram", "webhook"],
  "ai-reputation": ["twogis", "google-maps", "yandex-maps", "whatsapp", "telegram"],
  "kp-generator": ["whatsapp", "telegram", "email"],
  "team-telegram-tracker": ["telegram", "google-calendar"],
  "executive-team-pro": ["telegram", "whatsapp", "google-drive"],
  "ai-audio-analysis": ["whatsapp", "telegram", "sip"],
  "ads-control": ["meta-ads", "amocrm", "bitrix24", "telegram"],
  "meta-capi-analytics": ["meta-ads", "whatsapp", "amocrm", "bitrix24"],
  "corporate-ai-workspace": ["google-drive", "email", "webhook"],
  "business-automation-hub": ["amocrm", "bitrix24", "1c", "google-sheets", "email", "telegram", "webhook"],
  "custom-marketplace": ["whatsapp", "1c", "amocrm", "bitrix24", "webhook"],
  "omnichannel-support-desk": ["whatsapp", "instagram", "telegram", "email", "webhook"],
  "bi-owner-dashboard": ["amocrm", "bitrix24", "meta-ads", "1c", "google-sheets", "telegram"],
  "smart-document-archive": ["whatsapp", "email", "google-drive", "webhook"],
  "corporate-wiki-portal": ["google-drive", "telegram", "webhook"],
  "erp-operations-contour": ["1c", "amocrm", "bitrix24", "email", "webhook"],
  "1c-integration": ["1c", "whatsapp", "amocrm", "bitrix24", "meta-ads", "webhook"],
  "ai-content-factory": ["telegram", "linkedin", "threads", "x", "youtube", "google-calendar"],
  // Готово к слиянию PR #55 («Автопостинг в соцсети»)
  autoposting: ["telegram"],
};

export function getIntegrationById(id: IntegrationId): CatalogIntegration {
  const item = INTEGRATION_MAP.get(id);
  if (!item) {
    throw new Error(`Неизвестная интеграция каталога: ${id}`);
  }
  return item;
}

export function getServiceIntegrationIds(serviceId: string): IntegrationId[] {
  return SERVICE_INTEGRATIONS[serviceId] ?? [];
}

export function getServiceIntegrations(serviceId: string): CatalogIntegration[] {
  return getServiceIntegrationIds(serviceId).map(getIntegrationById);
}
