/**
 * Серверный резолвер реального статуса интеграций клиента для карточки `/superadmin/profile`.
 *
 * Возвращает только безопасные метаданные (статус, публичные домены/ID и ссылку
 * на экран настройки). Значения секретов и токенов НИКОГДА не попадают в ответ.
 */

import type {
  ClientIntegrationState,
  ClientIntegrationStatusItem,
  ClientProfileData,
} from "@/lib/client-profile-schema";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_WORKSPACE_ID,
  resolveConfiguredAutopostUrl,
  sanitizeAutopostUrl,
} from "@/lib/workspace-modules";

type ModuleSnapshot = {
  enabled: boolean;
  config: Record<string, unknown> | null;
};

type AgentSettingsSnapshot = {
  instagramEnabled?: boolean;
  whatsappEnabled?: boolean;
  wazzupEnabled?: boolean;
  threadsEnabled?: boolean;
  instagramCreds?: unknown;
  whatsappCreds?: unknown;
  telegramCreds?: unknown;
  threadsCreds?: unknown;
};

const STATE_RANK: Record<ClientIntegrationState, number> = {
  connected: 0,
  partial: 1,
  disconnected: 2,
};

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function hasEnv(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

function envTrue(name: string): boolean {
  return (process.env[name] || "").trim().toLowerCase() === "true";
}

function hasAnyNonEmptyString(obj: unknown, keys?: string[]): boolean {
  const rec = asObject(obj);
  if (!rec) return false;
  const entries = keys ? keys.map((k) => rec[k]) : Object.values(rec);
  return entries.some((v) => typeof v === "string" && v.trim().length > 0);
}

function hostLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export async function resolveClientIntegrations(
  workspaceId: string,
  profile: ClientProfileData
): Promise<ClientIntegrationStatusItem[]> {
  const rows = await prisma.workspaceModule
    .findMany({
      where: { workspaceId },
      select: { moduleKey: true, enabled: true, config: true },
    })
    .catch(() => []);

  const modules = new Map<string, ModuleSnapshot>();
  for (const row of rows) {
    modules.set(row.moduleKey, {
      enabled: Boolean(row.enabled),
      config: asObject(row.config),
    });
  }
  const mod = (key: string) => modules.get(key);

  // Настройки основного сервера и AgentSettings применяются только к воркспейсу default,
  // чтобы ключи и каналы MayDi не «протекали» в карточки отдельных клиентов.
  const isPrimary = workspaceId === DEFAULT_WORKSPACE_ID;

  let agentSettings: AgentSettingsSnapshot | null = null;
  if (isPrimary) {
    const delegate = (
      prisma as unknown as {
        agentSettings?: {
          findUnique?: (args: {
            where: { id: string };
            select: Record<string, boolean>;
          }) => Promise<AgentSettingsSnapshot | null>;
        };
      }
    ).agentSettings;
    if (typeof delegate?.findUnique === "function") {
      agentSettings = await delegate
        .findUnique({
          where: { id: "default" },
          select: {
            instagramEnabled: true,
            whatsappEnabled: true,
            wazzupEnabled: true,
            threadsEnabled: true,
            instagramCreds: true,
            whatsappCreds: true,
            telegramCreds: true,
            threadsCreds: true,
          },
        })
        .catch(() => null);
    }
  }

  const autopostMod = mod("autopost");
  const autopostUrl =
    sanitizeAutopostUrl(autopostMod?.config?.url) ||
    (profile.domains.autopostDomain
      ? sanitizeAutopostUrl(`https://${profile.domains.autopostDomain}`)
      : null) ||
    (isPrimary ? resolveConfiguredAutopostUrl() : null);

  const items: ClientIntegrationStatusItem[] = [];

  // 1. amoCRM
  {
    const amoMod = mod("amocrm_sync");
    const amoOn = Boolean(amoMod?.enabled) || (isPrimary && envTrue("AMO_ENABLED"));
    const amoDomain = profile.channels.amocrmDomain.trim();
    const hasEnvCreds =
      isPrimary && (hasEnv("AMO_LONG_LIVED_TOKEN") || hasEnv("AMOCRM_WEBHOOK_SECRET"));
    const isAmoSelected = profile.channels.crmType === "amocrm";

    let state: ClientIntegrationState = "disconnected";
    let detail = "Не подключена";
    if (amoOn && (hasEnvCreds || Boolean(amoDomain))) {
      state = "connected";
      detail = amoDomain ? `Домен: ${amoDomain}` : "Синхронизация включена";
    } else if (amoOn || Boolean(amoDomain) || isAmoSelected) {
      state = "partial";
      detail = amoOn
        ? "Модуль включён, укажите домен и токен"
        : amoDomain
          ? `Указан домен ${amoDomain}, модуль выключен`
          : "Выбрана в профиле, требуется подключение";
    }

    items.push({
      id: "amocrm",
      title: "amoCRM",
      category: "crm",
      state,
      detail,
      manageHref: "/integrations",
    });
  }

  // 2. Битрикс24
  {
    const b24Mod = mod("bitrix24_sync");
    const b24On = Boolean(b24Mod?.enabled) || (isPrimary && envTrue("BITRIX24_ENABLED"));
    const b24Portal = profile.channels.bitrixPortalUrl.trim();
    const hasB24Webhook =
      (isPrimary && hasEnv("BITRIX24_WEBHOOK_URL")) ||
      hasAnyNonEmptyString(b24Mod?.config, ["webhookUrl"]);
    const isB24Selected = profile.channels.crmType === "bitrix24";

    let state: ClientIntegrationState = "disconnected";
    let detail = "Не подключена";
    if (b24On && (hasB24Webhook || Boolean(b24Portal))) {
      state = "connected";
      detail = b24Portal ? `Портал: ${hostLabel(b24Portal)}` : "Вебхук настроен";
    } else if (b24On || Boolean(b24Portal) || isB24Selected) {
      state = "partial";
      detail = b24On
        ? "Модуль включён, требуется вебхук портала"
        : b24Portal
          ? `Указан портал ${hostLabel(b24Portal)}, модуль выключен`
          : "Выбрана в профиле, требуется подключение";
    }

    items.push({
      id: "bitrix24",
      title: "Битрикс24",
      category: "crm",
      state,
      detail,
      manageHref: "/integrations",
    });
  }

  // 3. Meta Ads и CAPI
  {
    const bridgeOn = Boolean(mod("cool_traffic_bridge")?.enabled);
    const capiOn = Boolean(mod("capi_sync")?.enabled);
    const hasProfileMetaIds = Boolean(
      profile.meta.adAccountId || profile.meta.datasetId || profile.meta.pixelId
    );
    const hasCoolTrafficEnv =
      isPrimary && hasEnv("COOL_TRAFFIC_URL") && hasEnv("COOL_TRAFFIC_API_KEY");

    let state: ClientIntegrationState = "disconnected";
    let detail = "Модули аналитики выключены";
    if ((bridgeOn || capiOn) && (hasProfileMetaIds || hasCoolTrafficEnv)) {
      state = "connected";
      const parts: string[] = [];
      if (profile.meta.adAccountId) parts.push(`act_${profile.meta.adAccountId}`);
      if (capiOn) parts.push("CAPI");
      if (bridgeOn) parts.push("атрибуция");
      detail = parts.length > 0 ? parts.join(" · ") : "Передача конверсий активна";
    } else if (
      hasProfileMetaIds ||
      Boolean(profile.meta.businessId) ||
      profile.secretsChecklist.metaAccessToken ||
      bridgeOn ||
      capiOn
    ) {
      state = "partial";
      detail =
        bridgeOn || capiOn
          ? "Модули включены, заполните ID Meta"
          : "ID Meta указаны, модули ещё не включены";
    }

    items.push({
      id: "meta-ads",
      title: "Meta Ads и CAPI",
      category: "meta",
      state,
      detail,
      manageHref: "/analytics",
    });
  }

  // 4. Facebook Pages
  {
    const fbUrl = profile.meta.facebookPageUrl.trim();
    let state: ClientIntegrationState = "disconnected";
    let detail = "Страница не указана";
    if (fbUrl && (Boolean(autopostUrl) || profile.secretsChecklist.metaAccessToken)) {
      state = "connected";
      detail = autopostUrl
        ? `Страница привязана · ${hostLabel(autopostUrl)}`
        : "Страница привязана, токен Meta отмечен";
    } else if (fbUrl || Boolean(autopostUrl)) {
      state = "partial";
      detail = fbUrl
        ? "Страница указана, требуется подключение автопостинга или токена"
        : `Доступен автопостинг ${autopostUrl ? hostLabel(autopostUrl) : ""}, укажите ссылку на страницу`;
    }

    items.push({
      id: "facebook",
      title: "Facebook Pages",
      category: "meta",
      state,
      detail,
      manageHref: autopostUrl || "/ads",
      external: Boolean(autopostUrl),
    });
  }

  // 5. Instagram
  {
    const igModOn = Boolean(mod("instagram_ai")?.enabled);
    const agentIgOn = isPrimary && Boolean(agentSettings?.instagramEnabled);
    const hasIgCreds =
      isPrimary &&
      (hasAnyNonEmptyString(agentSettings?.instagramCreds) ||
        (hasEnv("INSTAGRAM_PAGE_ACCESS_TOKEN") &&
          hasEnv("INSTAGRAM_BUSINESS_ACCOUNT_ID")));
    const hasIgProfile = Boolean(profile.meta.igAccountId);

    let state: ClientIntegrationState = "disconnected";
    let detail = "Канал AI-продавца выключен";
    if (
      agentIgOn ||
      igModOn ||
      (hasIgProfile && profile.secretsChecklist.metaAccessToken)
    ) {
      state = "connected";
      detail = hasIgProfile
        ? `IG ID: ${profile.meta.igAccountId}`
        : "Канал Instagram активен";
    } else if (hasIgProfile || hasIgCreds) {
      state = "partial";
      detail = "Данные указаны, канал AI-продавца выключен";
    }

    items.push({
      id: "instagram",
      title: "Instagram",
      category: "messengers",
      state,
      detail,
      manageHref: "/sales",
    });
  }

  // 6. WhatsApp Business
  {
    const waModOn = Boolean(mod("whatsapp_ai")?.enabled);
    const agentWaOn = isPrimary && Boolean(agentSettings?.whatsappEnabled);
    const hasWaCreds =
      isPrimary &&
      (hasAnyNonEmptyString(agentSettings?.whatsappCreds) ||
        (hasEnv("WHATSAPP_ACCESS_TOKEN") && hasEnv("WHATSAPP_PHONE_NUMBER_ID")));
    const hasWaba = Boolean(profile.meta.wabaId);
    const hasPhone = Boolean(profile.channels.whatsappNumber);

    let state: ClientIntegrationState = "disconnected";
    let detail = "Канал AI-продавца выключен";
    if (
      agentWaOn ||
      waModOn ||
      (hasWaba && hasPhone && profile.secretsChecklist.metaAccessToken)
    ) {
      state = "connected";
      detail = hasPhone
        ? `Номер: ${profile.channels.whatsappNumber}`
        : hasWaba
          ? `WABA: ${profile.meta.wabaId}`
          : "Канал WhatsApp активен";
    } else if (hasWaba || hasPhone || hasWaCreds) {
      state = "partial";
      detail = hasWaba
        ? `WABA: ${profile.meta.wabaId} · канал AI-продавца выключен`
        : "Данные указаны, канал AI-продавца выключен";
    }

    items.push({
      id: "whatsapp",
      title: "WhatsApp Business",
      category: "messengers",
      state,
      detail,
      manageHref: "/sales",
    });
  }

  // 7. Threads
  {
    const agentThOn = isPrimary && Boolean(agentSettings?.threadsEnabled);
    const hasThCreds =
      isPrimary &&
      (hasAnyNonEmptyString(agentSettings?.threadsCreds, ["appId", "userId"]) ||
        hasEnv("THREADS_ACCESS_TOKEN"));

    let state: ClientIntegrationState = "disconnected";
    let detail = "Не подключена";
    if (agentThOn) {
      state = "connected";
      detail = "Канал Threads активен";
    } else if (hasThCreds) {
      state = "partial";
      detail = "Ключи сохранены, канал выключен";
    }

    items.push({
      id: "threads",
      title: "Threads",
      category: "messengers",
      state,
      detail,
      manageHref: "/sales",
    });
  }

  // 8. Wazzup
  {
    const agentWzOn = isPrimary && Boolean(agentSettings?.wazzupEnabled);
    const hasWzKey =
      profile.secretsChecklist.wazzupApiKey ||
      (isPrimary && hasEnv("WAZZUP_API_KEY"));

    let state: ClientIntegrationState = "disconnected";
    let detail = "Не подключена";
    if (agentWzOn || (profile.channels.wazzupEnabled && profile.secretsChecklist.wazzupApiKey)) {
      state = "connected";
      detail = "Шлюз мессенджеров активен";
    } else if (profile.channels.wazzupEnabled || hasWzKey) {
      state = "partial";
      detail = profile.channels.wazzupEnabled
        ? "Включён в профиле, отметьте API-ключ"
        : "API-ключ задан, канал выключен";
    }

    items.push({
      id: "wazzup",
      title: "Wazzup",
      category: "messengers",
      state,
      detail,
      manageHref: "/sales",
    });
  }

  // 9. Telegram
  {
    const tgModOn = Boolean(mod("telegram_task_tracker")?.enabled);
    const hasBot =
      isPrimary &&
      (hasEnv("ADMIN_BOT_TOKEN") ||
        hasEnv("CLIENT_BOT_TOKEN") ||
        hasAnyNonEmptyString(agentSettings?.telegramCreds));
    const tgChannel = profile.channels.telegramChannel.trim();
    const hasProfileTg = Boolean(tgChannel || profile.channels.telegramAlertChatId.trim());

    let state: ClientIntegrationState = "disconnected";
    let detail = "Не подключён";
    if (tgModOn || hasBot || (hasProfileTg && profile.secretsChecklist.telegramBotToken)) {
      state = "connected";
      detail = tgChannel
        ? `Канал: ${tgChannel}`
        : tgModOn
          ? "Трекер задач и уведомления активны"
          : "Telegram-бот настроен";
    } else if (hasProfileTg) {
      state = "partial";
      detail = "Указан канал/чат, добавьте токен бота";
    }

    items.push({
      id: "telegram",
      title: "Telegram",
      category: "messengers",
      state,
      detail,
      manageHref: "/integrations",
    });
  }

  // 10. Google Календарь
  {
    const calMod = mod("google_calendar_sync");
    const calId =
      (typeof calMod?.config?.calendarId === "string" && calMod.config.calendarId.trim()) ||
      profile.channels.googleCalendarId.trim();
    const hasSa =
      (isPrimary &&
        (hasEnv("GOOGLE_SERVICE_ACCOUNT_FILE") || hasEnv("GOOGLE_SERVICE_ACCOUNT_JSON"))) ||
      hasAnyNonEmptyString(calMod?.config, ["accessToken", "access_token"]);

    let state: ClientIntegrationState = "disconnected";
    let detail = "Не подключён";
    if (calMod?.enabled && (Boolean(calId) || hasSa)) {
      state = "connected";
      detail = calId ? calId : "Сервисный аккаунт подключён";
    } else if (Boolean(calId) || Boolean(calMod?.enabled)) {
      state = "partial";
      detail = calMod?.enabled
        ? "Модуль включён, укажите Calendar ID"
        : `Указан ${calId}, модуль выключен`;
    }

    items.push({
      id: "google-calendar",
      title: "Google Календарь",
      category: "workspace",
      state,
      detail,
      manageHref: "/integrations",
    });
  }

  // 11. Заявки с сайтов / Webhook
  {
    const webMod = mod("web_lead_webhook");
    const enabled = Boolean(webMod?.enabled);
    items.push({
      id: "webhook",
      title: "Заявки с сайтов",
      category: "workspace",
      state: enabled ? "connected" : "disconnected",
      detail: enabled ? "Приём вебхуков включён" : "Модуль приёма заявок выключен",
      manageHref: "/integrations",
    });
  }

  // 12. Автопостинг
  {
    const inProducts = profile.products.includes("autopost");
    const modAllows = autopostMod ? autopostMod.enabled : true;

    let state: ClientIntegrationState = "disconnected";
    let detail = "Не подключён";
    if (modAllows && Boolean(autopostUrl) && (inProducts || Boolean(autopostMod?.enabled) || isPrimary)) {
      state = "connected";
      detail = `Кабинет: ${hostLabel(autopostUrl!)}`;
    } else if (inProducts) {
      state = "partial";
      detail = "Выбран в профиле, укажите домен автопостинга";
    }

    items.push({
      id: "autopost",
      title: "Автопостинг",
      category: "messengers",
      state,
      detail,
      manageHref: autopostUrl || undefined,
      external: Boolean(autopostUrl),
    });
  }

  // Стабильная сортировка: подключённые → в настройке → не подключённые
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => STATE_RANK[a.item.state] - STATE_RANK[b.item.state] || a.index - b.index)
    .map((entry) => entry.item);
}
