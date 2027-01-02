import type { KNOWN_WORKSPACE_MODULES } from "@/lib/workspace-modules";

export type IntegrationCategory = "meta" | "crm" | "google" | "telegram" | "web";
export type ProductKey = "sales" | "team" | "ads" | "analytics";
export type KnownModuleKey = (typeof KNOWN_WORKSPACE_MODULES)[number];

export type IntegrationDescriptor = {
  id: string;
  moduleKey: KnownModuleKey;
  category: IntegrationCategory;
  title: string;
  description: string;
  webhookPath?: string;
  usedByProducts: ProductKey[];
  envKeys: string[];
};

/**
 * Единый реестр внешних интеграций платформы maydi.
 * Питает Центр интеграций (/integrations), документацию и проверки синхронности с WorkspaceModule.
 */
export const INTEGRATION_REGISTRY: readonly IntegrationDescriptor[] = [
  {
    id: "cool-traffic-bridge",
    moduleKey: "cool_traffic_bridge",
    category: "meta",
    title: "Мост атрибуции в cool-traffic-mvp",
    description: "Передача событий WhatsApp/Instagram (ctwa_clid, ad_id, campaign_id) и конверсий CRM в движок Meta.",
    usedByProducts: ["sales", "ads", "analytics"],
    envKeys: ["COOL_TRAFFIC_URL", "COOL_TRAFFIC_API_KEY", "COOL_TRAFFIC_PROJECT_ID"],
  },
  {
    id: "meta-capi-sync",
    moduleKey: "capi_sync",
    category: "meta",
    title: "Отправка событий в Meta CAPI",
    description: "Серверная передача квалифицированных лидов и покупок в Meta Conversions API с дедупликацией и окном 7 дней.",
    usedByProducts: ["sales", "analytics"],
    envKeys: ["META_ACCESS_TOKEN", "COOL_TRAFFIC_URL"],
  },
  {
    id: "whatsapp-ai",
    moduleKey: "whatsapp_ai",
    category: "meta",
    title: "WhatsApp Business Cloud API",
    description: "Приём входящих сообщений, извлечение ctwa_clid, авто-ответы AI-продавца и приветствия заявок с сайтов.",
    webhookPath: "/api/webhooks/whatsapp",
    usedByProducts: ["sales", "analytics"],
    envKeys: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET"],
  },
  {
    id: "instagram-ai",
    moduleKey: "instagram_ai",
    category: "meta",
    title: "Instagram Direct и комментарии",
    description: "Обработка Direct и комментариев Instagram, квалификация лидов и сбор рекламной атрибуции.",
    webhookPath: "/api/webhooks/instagram",
    usedByProducts: ["sales", "analytics"],
    envKeys: ["INSTAGRAM_PAGE_ACCESS_TOKEN", "INSTAGRAM_BUSINESS_ACCOUNT_ID", "INSTAGRAM_APP_SECRET"],
  },
  {
    id: "amocrm-sync",
    moduleKey: "amocrm_sync",
    category: "crm",
    title: "amoCRM",
    description: "Read-only диалоги для ИИ-аудита и вебхук смены стадий сделок в Meta CAPI.",
    webhookPath: "/api/webhooks/amocrm",
    usedByProducts: ["sales", "analytics"],
    envKeys: ["AMO_ENABLED", "AMOCRM_WEBHOOK_SECRET"],
  },
  {
    id: "bitrix24-sync",
    moduleKey: "bitrix24_sync",
    category: "crm",
    title: "Битрикс24",
    description: "Read-only диалоги, сверка сотрудников/сделок и вебхук стадий сделок в Meta CAPI.",
    webhookPath: "/api/webhooks/bitrix",
    usedByProducts: ["sales", "analytics"],
    envKeys: ["BITRIX24_ENABLED", "BITRIX24_WEBHOOK_URL", "BITRIX24_WEBHOOK_SECRET"],
  },
  {
    id: "google-calendar-sync",
    moduleKey: "google_calendar_sync",
    category: "google",
    title: "Google Календарь",
    description: "Синхронизация задач CrmTask и слотов планёрок (Пн/Пт) через общий service_account.json.",
    usedByProducts: ["sales", "team"],
    envKeys: ["GOOGLE_SERVICE_ACCOUNT_FILE", "GOOGLE_SERVICE_ACCOUNT_JSON"],
  },
  {
    id: "telegram-task-tracker",
    moduleKey: "telegram_task_tracker",
    category: "telegram",
    title: "Telegram-трекер задач и сводок",
    description: "Парсинг задач из рабочего чата, пинги по дедлайнам, эскалации и доставка планёрок Пн/Пт.",
    webhookPath: "/api/webhooks/telegram/tasks",
    usedByProducts: ["team"],
    envKeys: ["ADMIN_BOT_TOKEN", "TELEGRAM_TASKS_WEBHOOK_SECRET"],
  },
  {
    id: "web-lead-webhook",
    moduleKey: "web_lead_webhook",
    category: "web",
    title: "Заявки с сайтов (Tilda / Taplink / Webhook)",
    description: "Приём заявок с лендингов в CRM с UTM-атрибуцией и авто-приветствием в WhatsApp.",
    webhookPath: "/api/webhooks/leads/[workspaceId]",
    usedByProducts: ["sales", "analytics"],
    envKeys: ["WEB_LEAD_WEBHOOK_SECRET"],
  },
] as const;

export function getIntegrationById(id: string): IntegrationDescriptor | undefined {
  return INTEGRATION_REGISTRY.find((item) => item.id === id);
}

export function getIntegrationsByCategory(
  category: IntegrationCategory
): IntegrationDescriptor[] {
  return INTEGRATION_REGISTRY.filter((item) => item.category === category);
}

export function getIntegrationsForProduct(product: ProductKey): IntegrationDescriptor[] {
  return INTEGRATION_REGISTRY.filter((item) => item.usedByProducts.includes(product));
}
