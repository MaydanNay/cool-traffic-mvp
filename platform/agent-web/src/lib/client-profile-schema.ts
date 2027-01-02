/**
 * Клиент-безопасные типы и константы единого профиля клиента (без prisma и node:*).
 * Используются как в серверных модулях, так и в клиентских формах React.
 */

export const CLIENT_PROFILE_VERSION = 1;

export const CLIENT_PRODUCT_KEYS = [
  "sales_crm",
  "ai_voice",
  "sales_audit",
  "ai_reputation",
  "ai_audio",
  "ads_control",
  "autopost",
  "team_management",
] as const;

export type ClientProductKey = (typeof CLIENT_PRODUCT_KEYS)[number];

export type ClientProductCatalogItem = {
  key: ClientProductKey;
  title: string;
  description: string;
  /** Ключи WorkspaceModule, которыми управляет этот продукт. */
  workspaceModules: string[];
  /** Профиль Docker Compose на сервере клиента. */
  dockerProfile: string;
};

export const CLIENT_PRODUCT_CATALOG: ClientProductCatalogItem[] = [
  {
    key: "sales_crm",
    title: "Отдел продаж и AI-продавец",
    description: "CRM-воронка, единый inbox и автоответы в мессенджерах.",
    workspaceModules: ["crm_core", "ai_consultant"],
    dockerProfile: "sales-agent",
  },
  {
    key: "ai_voice",
    title: "AI-обзвон клиентов",
    description: "Голосовой AI-продавец для исходящих звонков по заявкам.",
    workspaceModules: ["ai_voice_sales"],
    dockerProfile: "core",
  },
  {
    key: "sales_audit",
    title: "AI-аудит продаж",
    description: "Разбор переписок и звонков менеджеров, поиск потерянных заявок.",
    workspaceModules: ["sales_ai_audit"],
    dockerProfile: "core",
  },
  {
    key: "ai_reputation",
    title: "AI-репутация",
    description: "Запрос оценки после визита, отзывы в 2ГИС / Google и перехват жалоб.",
    workspaceModules: ["ai_reputation"],
    dockerProfile: "core",
  },
  {
    key: "ai_audio",
    title: "AI-анализ аудио и встреч",
    description: "Локальная расшифровка голосовых и встреч (RU/KK), резюме, задачи и разбор продаж.",
    workspaceModules: ["ai_audio_analysis"],
    dockerProfile: "core",
  },
  {
    key: "ads_control",
    title: "Управление рекламой и Meta CAPI",
    description: "Аналитика Meta Ads, сквозная атрибуция и отправка конверсий в CAPI.",
    workspaceModules: ["ads_control", "capi_analytics", "cool_traffic_bridge", "capi_sync"],
    dockerProfile: "ads",
  },
  {
    key: "autopost",
    title: "Автопостинг в соцсети",
    description: "Отдельный кабинет с календарём публикаций в Telegram.",
    workspaceModules: [],
    dockerProfile: "autopost",
  },
  {
    key: "team_management",
    title: "Управление командой",
    description: "Задачи, планёрки, KPI команды и Telegram-трекер.",
    workspaceModules: ["team_management"],
    dockerProfile: "core",
  },
];

/** Набор модулей, синхронизируемых кнопкой «Применить модули». */
export const MANAGED_PROFILE_MODULES: ReadonlyArray<string> = Array.from(
  new Set(CLIENT_PRODUCT_CATALOG.flatMap((item) => item.workspaceModules))
);

/** Вычисляет какие управляемые модули включатся и какие отключатся по списку продуктов. */
export function computeManagedModuleDiff(products: ReadonlyArray<ClientProductKey>): {
  toEnable: string[];
  toDisable: string[];
} {
  const selected = new Set<ClientProductKey>(products);
  const enabledKeys = new Set<string>();
  for (const item of CLIENT_PRODUCT_CATALOG) {
    if (selected.has(item.key)) {
      for (const mk of item.workspaceModules) {
        enabledKeys.add(mk);
      }
    }
  }
  const toEnable: string[] = [];
  const toDisable: string[] = [];
  for (const mk of MANAGED_PROFILE_MODULES) {
    if (enabledKeys.has(mk)) toEnable.push(mk);
    else toDisable.push(mk);
  }
  return { toEnable, toDisable };
}

export const CLIENT_CURRENCIES = ["KZT", "USD", "RUB"] as const;
export type ClientCurrency = (typeof CLIENT_CURRENCIES)[number];

export const CLIENT_CRM_TYPES = ["maydi", "amocrm", "bitrix24", "none"] as const;
export type ClientCrmType = (typeof CLIENT_CRM_TYPES)[number];

export type ClientSecretsChecklist = {
  metaAccessToken: boolean;
  metaAppSecret: boolean;
  telegramBotToken: boolean;
  wazzupApiKey: boolean;
  voiceSalesApiKey: boolean;
};

export type ClientProfileData = {
  company: {
    brandName: string;
    legalName: string;
    niche: string;
    websiteUrl: string;
    logoUrl: string;
    city: string;
    timezone: string;
    currency: ClientCurrency;
    contactName: string;
    contactPhone: string;
    contactTelegram: string;
    contactEmail: string;
  };
  domains: {
    primaryDomain: string;
    salesDomain: string;
    adsDomain: string;
    reviewsDomain: string;
    autopostDomain: string;
  };
  products: ClientProductKey[];
  meta: {
    businessId: string;
    adAccountId: string;
    datasetId: string;
    pixelId: string;
    wabaId: string;
    igAccountId: string;
    igDatasetId: string;
    facebookPageUrl: string;
  };
  channels: {
    whatsappNumber: string;
    telegramChannel: string;
    telegramAlertChatId: string;
    wazzupEnabled: boolean;
    googleCalendarId: string;
    crmType: ClientCrmType;
    amocrmDomain: string;
    bitrixPortalUrl: string;
  };
  notes: {
    clientNotes: string;
    adminNotes: string;
  };
  secretsChecklist: ClientSecretsChecklist;
};

export type ClientProfileInviteSummary = {
  active: boolean;
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  lastSubmittedAt: string | null;
  submissionsCount: number;
};

export type AdminClientProfileDTO = {
  workspaceId: string;
  exists: boolean;
  updatedAt: string | null;
  profile: ClientProfileData;
  inviteSummary: ClientProfileInviteSummary;
};

export type PublicClientProfileData = Omit<
  ClientProfileData,
  "notes" | "secretsChecklist"
> & {
  clientNotes: string;
};

export type PublicClientProfileDTO = {
  brandTitle: string;
  profile: PublicClientProfileData;
  lastSubmittedAt: string | null;
  expiresAt: string;
};

export type ClientIntegrationState = "connected" | "partial" | "disconnected";
export type ClientIntegrationCategory = "crm" | "meta" | "messengers" | "workspace";
export type ClientIntegrationLogoId =
  | "amocrm"
  | "bitrix24"
  | "meta-ads"
  | "facebook"
  | "instagram"
  | "whatsapp"
  | "threads"
  | "wazzup"
  | "telegram"
  | "google-calendar"
  | "webhook"
  | "autopost";

export type ClientIntegrationStatusItem = {
  id: ClientIntegrationLogoId;
  title: string;
  category: ClientIntegrationCategory;
  state: ClientIntegrationState;
  detail: string;
  manageHref?: string;
  external?: boolean;
};
