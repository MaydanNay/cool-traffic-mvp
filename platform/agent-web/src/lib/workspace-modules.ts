import { Prisma } from "@prisma/client";
import { getCoolTrafficConfig } from "@/lib/cool-traffic-client";
import { isModuleAllowedByClient } from "@/lib/client-products";
import { prisma } from "@/lib/prisma";

export const DEFAULT_WORKSPACE_ID = "default";

/** Служебные ключи хранения в WorkspaceModule, скрытые от ручного редактирования JSON. */
export const CLIENT_PROFILE_MODULE_KEY = "client_profile";
export const AUDIO_ANALYSES_STORAGE_KEY = "audio_analyses_store";
export const INTERNAL_WORKSPACE_STORAGE_KEYS = new Set<string>([
  CLIENT_PROFILE_MODULE_KEY,
  AUDIO_ANALYSES_STORAGE_KEY,
]);

export const KNOWN_WORKSPACE_MODULES = [
  "crm_core",
  "team_management",
  "ads_control",
  "capi_analytics",
  "cool_traffic_bridge",
  "sales_ai_audit",
  "ai_reputation",
  "ai_audio_analysis",
  "ai_voice_sales",
  "autopost",
  "google_calendar_sync",
  "telegram_task_tracker",
  "ai_consultant",
  "lead_capture",
  "capi_sync",
  "whatsapp_ai",
  "instagram_ai",
  "instagram_comments",
  "amocrm_sync",
  "bitrix24_sync",
  "web_lead_webhook",
] as const;

export type WorkspaceModuleGroup = "product" | "integration";

export type WorkspaceModuleCatalogItem = {
  moduleKey: string;
  group: WorkspaceModuleGroup;
  title: string;
  description: string;
  status: "active" | "planned";
  envFallback: () => boolean;
};

/** Проверяет, что URL автопостинга безопасен (только http/https), и нормализует хвост. */
export function sanitizeAutopostUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.pathname === "/" && !parsed.search && !parsed.hash) return parsed.origin;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** Читает адрес кабинета автопостинга из AUTOPOST_PUBLIC_URL или AUTOPOST_DOMAIN. */
export function resolveConfiguredAutopostUrl(): string | null {
  const explicit = sanitizeAutopostUrl(process.env.AUTOPOST_PUBLIC_URL);
  if (explicit) return explicit;
  const domain = (process.env.AUTOPOST_DOMAIN || "").trim();
  if (!domain || domain.includes("://")) return null;
  return sanitizeAutopostUrl(`https://${domain}`);
}

export const WORKSPACE_MODULE_CATALOG: WorkspaceModuleCatalogItem[] = [
  {
    moduleKey: "crm_core",
    group: "product",
    title: "Отдел продаж: CRM и воронка сделок",
    description: "Канбан-доска сделок, рекламная атрибуция, задачи по сделкам и экспорт.",
    status: "active",
    envFallback: () => true,
  },
  {
    moduleKey: "ai_consultant",
    group: "product",
    title: "Отдел продаж: AI-продавец и диалоги",
    description: "Автоматические ответы AI-продавца и единый inbox WhatsApp, Instagram и Telegram.",
    status: "active",
    envFallback: () => true,
  },
  {
    moduleKey: "sales_ai_audit",
    group: "product",
    title: "Отдел продаж: ИИ-аудит (Контроль)",
    description: "Автоматический и ручной разбор переписок менеджеров с поиском потерянных заявок и задержек ответа.",
    status: "active",
    envFallback: () => false,
  },
  {
    moduleKey: "ai_reputation",
    group: "product",
    title: "Продукт: AI-репутация (2ГИС / Google)",
    description: "Автозапрос оценки после визита: клиент может оставить отзыв в 2ГИС/Google Maps, а жалоба с низкой оценкой сразу приходит руководителю.",
    status: "active",
    envFallback: () => false,
  },
  {
    moduleKey: "ai_audio_analysis",
    group: "product",
    title: "Продукт: AI-анализ аудио и встреч",
    description: "Расшифровка голосовых и записей встреч (RU/KK) с AI-резюме, задачами, разбором продаж и свободными вопросами.",
    status: "active",
    envFallback: () => false,
  },
  {
    moduleKey: "ai_voice_sales",
    group: "product",
    title: "Отдел продаж: AI-обзвон клиентов (голосовой AI-продавец)",
    description: "Исходящий обзвон заявок через LiveKit SIP + GPT-Live: детектор автоответчика, квалификация hot/warm/cold, перезвоны и запись отчёта в CRM.",
    status: "active",
    envFallback: () => Boolean((process.env.VOICE_SALES_URL || "").trim()),
  },
  {
    moduleKey: "team_management",
    group: "product",
    title: "Продукт: Управление командой",
    description: "Отдельный кабинет задач, планёрок (Пн/Пт), KPI команды и Telegram-трекера.",
    status: "active",
    envFallback: () => true,
  },
  {
    moduleKey: "ads_control",
    group: "product",
    title: "Продукт: Пульт управления рекламой",
    description: "Отдельный кабинет таргетолога: Meta Ads, РНП, алерты, база связок и онбординг.",
    status: "active",
    envFallback: () => true,
  },
  {
    moduleKey: "capi_analytics",
    group: "product",
    title: "Продукт: Сквозная аналитика и Meta CAPI",
    description: "Единый дашборд: статистика в тенге, ROI по креативам с превью, база лидов (с CRM и без CRM) и лог Meta CAPI.",
    status: "active",
    envFallback: () => true,
  },
  {
    moduleKey: "autopost",
    group: "product",
    title: "Продукт: Автопостинг в соцсети",
    description: "Отдельный кабинет с календарём публикаций в Telegram, Instagram, Threads, Facebook Pages и YouTube.",
    status: "active",
    envFallback: () => Boolean(resolveConfiguredAutopostUrl()),
  },
  {
    moduleKey: "lead_capture",
    group: "product",
    title: "Приём и сохранение лидов",
    description: "Создание и обогащение карточек лидов из входящих диалогов (задел).",
    status: "planned",
    envFallback: () => true,
  },
  {
    moduleKey: "cool_traffic_bridge",
    group: "integration",
    title: "Мост атрибуции в cool-traffic-mvp",
    description: "Отправка событий WhatsApp/Instagram (referral, ctwa_clid, ad_id) в cool-traffic-mvp.",
    status: "active",
    envFallback: () => getCoolTrafficConfig().enabled,
  },
  {
    moduleKey: "capi_sync",
    group: "integration",
    title: "Отправка событий в Meta CAPI",
    description: "Серверная синхронизация квалифицированных лидов и покупок в Meta Conversions API.",
    status: "active",
    envFallback: () => false,
  },
  {
    moduleKey: "google_calendar_sync",
    group: "integration",
    title: "Синхронизация с Google Calendar",
    description: "Создание слотов планёрок (пн/пт) и синхронизация задач CrmTask с календарём тенанта.",
    status: "active",
    envFallback: () => false,
  },
  {
    moduleKey: "telegram_task_tracker",
    group: "integration",
    title: "Telegram-трекер задач и сводок",
    description: "Парсинг задач из рабочего чата, пинги по дедлайнам, эскалации и доставка сводок Пн/Пт.",
    status: "active",
    envFallback: () => false,
  },
  {
    moduleKey: "amocrm_sync",
    group: "integration",
    title: "Интеграция с amoCRM",
    description: "Read-only диалоги, вебхук стадий сделок (/api/webhooks/amocrm) в Meta CAPI и маппинг этапов.",
    status: "active",
    envFallback: () =>
      (process.env.AMO_ENABLED || "").trim().toLowerCase() === "true" ||
      (process.env.AMOCRM_ENABLED || "").trim().toLowerCase() === "true",
  },
  {
    moduleKey: "bitrix24_sync",
    group: "integration",
    title: "Интеграция с Битрикс24",
    description: "Read-only диалоги, приём вебхуков, статус портала и сверка пользователей/сделок Битрикс24.",
    status: "active",
    envFallback: () => (process.env.BITRIX24_ENABLED || "").trim().toLowerCase() === "true",
  },
  {
    moduleKey: "web_lead_webhook",
    group: "integration",
    title: "Заявки с сайтов (Tilda / Taplink / Webhook)",
    description: "Приём заявок с лендингов и форм в CRM с UTM-атрибуцией и авто-приветствием в WhatsApp.",
    status: "active",
    envFallback: () => false,
  },
];

export type KnownWorkspaceModule = (typeof KNOWN_WORKSPACE_MODULES)[number];

export type WorkspaceModuleDTO = {
  workspaceId: string;
  moduleKey: string;
  enabled: boolean;
  config: Record<string, unknown> | null;
  updatedAt: string;
};

export type WorkspaceModuleEffectiveDTO = {
  workspaceId: string;
  moduleKey: string;
  group: WorkspaceModuleGroup;
  title: string;
  description: string;
  status: "active" | "planned";
  enabled: boolean;
  source: "db" | "env";
  envFallback: boolean;
  config: Record<string, unknown> | null;
  updatedAt: string | null;
};

export type KnownWorkspaceSummary = {
  workspaceId: string;
  brandName?: string;
  overrideCount: number;
  bridgeEnabled: boolean;
};

type CacheEntry = {
  enabled: boolean;
  config: Record<string, unknown> | null;
  expiresAt: number;
};

const CACHE_TTL_MS = 15_000;
const moduleCache = new Map<string, CacheEntry>();

const WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const MODULE_KEY_RE = /^[a-z0-9_]{2,64}$/;

export function normalizeWorkspaceId(raw: string | undefined | null): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return DEFAULT_WORKSPACE_ID;
  if (!WORKSPACE_ID_RE.test(trimmed)) {
    throw new Error("Некорректный workspaceId");
  }
  return trimmed;
}

export function normalizeModuleKey(raw: string | undefined | null): string {
  const trimmed = (raw || "").trim().toLowerCase();
  if (!MODULE_KEY_RE.test(trimmed)) {
    throw new Error("Некорректный moduleKey (допустимы a-z, 0-9, _)");
  }
  return trimmed;
}

function cacheKey(workspaceId: string, moduleKey: string): string {
  return `${workspaceId}\0${moduleKey}`;
}

export function clearWorkspaceModuleCache(): void {
  moduleCache.clear();
}

function asConfigObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Проверяет, включён ли модуль для workspaceId.
 * Если записи в БД нет (или БД недоступна), возвращает fallback (по умолчанию false).
 */
export async function isWorkspaceModuleEnabled(
  workspaceIdRaw: string | undefined | null,
  moduleKeyRaw: string,
  opts?: { fallback?: boolean; bypassCache?: boolean }
): Promise<boolean> {
  const fallback = opts?.fallback ?? false;
  let workspaceId: string;
  let moduleKey: string;
  try {
    workspaceId = normalizeWorkspaceId(workspaceIdRaw);
    moduleKey = normalizeModuleKey(moduleKeyRaw);
  } catch {
    return fallback;
  }
  if (!isModuleAllowedByClient(moduleKey)) return false;

  const key = cacheKey(workspaceId, moduleKey);
  const now = Date.now();
  if (!opts?.bypassCache) {
    const cached = moduleCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.enabled;
    }
  }

  try {
    const row = await prisma.workspaceModule.findUnique({
      where: {
        workspaceId_moduleKey: { workspaceId, moduleKey },
      },
      select: { enabled: true, config: true },
    });
    if (!row) {
      return fallback;
    }
    moduleCache.set(key, {
      enabled: row.enabled,
      config: asConfigObject(row.config),
      expiresAt: now + CACHE_TTL_MS,
    });
    return row.enabled;
  } catch (error) {
    console.error("[workspace-modules] не удалось прочитать статус модуля", {
      workspaceId,
      moduleKey,
      error: error instanceof Error ? error.message : String(error),
    });
    return fallback;
  }
}

/**
 * Возвращает per-tenant JSON-конфиг модуля из БД (или из кеша), либо null.
 * throwOnError: сбой базы не выдаётся за отсутствие настроек.
 */
export async function getWorkspaceModuleConfig(
  workspaceIdRaw: string | undefined | null,
  moduleKeyRaw: string,
  opts?: { throwOnError?: boolean }
): Promise<Record<string, unknown> | null> {
  let workspaceId: string;
  let moduleKey: string;
  try {
    workspaceId = normalizeWorkspaceId(workspaceIdRaw);
    moduleKey = normalizeModuleKey(moduleKeyRaw);
  } catch {
    return null;
  }

  const key = cacheKey(workspaceId, moduleKey);
  const now = Date.now();
  const cached = moduleCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.config;
  }

  try {
    const row = await prisma.workspaceModule.findUnique({
      where: {
        workspaceId_moduleKey: { workspaceId, moduleKey },
      },
      select: { enabled: true, config: true },
    });
    if (!row) return null;
    const config = asConfigObject(row.config);
    moduleCache.set(key, {
      enabled: row.enabled,
      config,
      expiresAt: now + CACHE_TTL_MS,
    });
    return config;
  } catch (error) {
    if (opts?.throwOnError) throw error;
    return null;
  }
}

export async function listWorkspaceModules(
  workspaceIdRaw?: string | null
): Promise<WorkspaceModuleDTO[]> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const rows = await prisma.workspaceModule.findMany({
    where: { workspaceId },
    orderBy: { moduleKey: "asc" },
  });
  return rows.map((row) => ({
    workspaceId: row.workspaceId,
    moduleKey: row.moduleKey,
    enabled: row.enabled,
    config: asConfigObject(row.config),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function listWorkspaceModulesWithEffectiveState(
  workspaceIdRaw?: string | null
): Promise<WorkspaceModuleEffectiveDTO[]> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const dbRows = await listWorkspaceModules(workspaceId);
  const byKey = new Map(dbRows.map((row) => [row.moduleKey, row]));

  const result: WorkspaceModuleEffectiveDTO[] = WORKSPACE_MODULE_CATALOG.map((item) => {
    const dbRow = byKey.get(item.moduleKey);
    const envFallback = item.envFallback();
    if (dbRow) {
      byKey.delete(item.moduleKey);
      return {
        workspaceId,
        moduleKey: item.moduleKey,
        group: item.group,
        title: item.title,
        description: item.description,
        status: item.status,
        enabled: dbRow.enabled && isModuleAllowedByClient(item.moduleKey),
        source: "db",
        envFallback,
        config: dbRow.config,
        updatedAt: dbRow.updatedAt,
      };
    }
    return {
      workspaceId,
      moduleKey: item.moduleKey,
      group: item.group,
      title: item.title,
      description: item.description,
      status: item.status,
      enabled: envFallback && isModuleAllowedByClient(item.moduleKey),
      source: "env",
      envFallback,
      config: null,
      updatedAt: null,
    };
  });

  // Кастомные модули из БД, которых нет в базовом каталоге (служебные ключи скрываем)
  for (const row of byKey.values()) {
    if (INTERNAL_WORKSPACE_STORAGE_KEYS.has(row.moduleKey)) continue;
    const inferredGroup: WorkspaceModuleGroup =
      row.moduleKey.startsWith("integration_") ||
      row.moduleKey.endsWith("_sync") ||
      row.moduleKey.endsWith("_webhook")
        ? "integration"
        : "product";
    result.push({
      workspaceId,
      moduleKey: row.moduleKey,
      group: inferredGroup,
      title: row.moduleKey,
      description: "Пользовательский модуль",
      status: "planned",
      enabled: row.enabled,
      source: "db",
      envFallback: false,
      config: row.config,
      updatedAt: row.updatedAt,
    });
  }

  return result;
}

export async function listKnownWorkspaces(): Promise<KnownWorkspaceSummary[]> {
  const rows = await prisma.workspaceModule.findMany({
    select: { workspaceId: true, moduleKey: true, enabled: true, config: true },
    orderBy: { workspaceId: "asc" },
  });

  const ids = new Set<string>([DEFAULT_WORKSPACE_ID]);
  const envProject = process.env.COOL_TRAFFIC_PROJECT_ID?.trim();
  if (envProject && WORKSPACE_ID_RE.test(envProject)) {
    ids.add(envProject);
  }
  for (const row of rows) {
    ids.add(row.workspaceId);
  }

  const defaultBridge = getCoolTrafficConfig().enabled;
  return Array.from(ids)
    .sort((a, b) => (a === DEFAULT_WORKSPACE_ID ? -1 : b === DEFAULT_WORKSPACE_ID ? 1 : a.localeCompare(b)))
    .map((workspaceId) => {
      const wsRows = rows.filter((r) => r.workspaceId === workspaceId);
      const bridgeRow = wsRows.find((r) => r.moduleKey === "cool_traffic_bridge");
      const profileRow = wsRows.find((r) => r.moduleKey === CLIENT_PROFILE_MODULE_KEY);
      const profileCfg = asConfigObject(profileRow?.config);
      const profileObj = asConfigObject(profileCfg?.profile);
      const companyObj = asConfigObject(profileObj?.company);
      const brandName =
        typeof companyObj?.brandName === "string" && companyObj.brandName.trim()
          ? companyObj.brandName.trim()
          : undefined;
      return {
        workspaceId,
        ...(brandName ? { brandName } : {}),
        overrideCount: wsRows.filter(
          (r) => !INTERNAL_WORKSPACE_STORAGE_KEYS.has(r.moduleKey)
        ).length,
        bridgeEnabled: bridgeRow ? bridgeRow.enabled : defaultBridge,
      };
    });
}

export async function setWorkspaceModuleEnabled(params: {
  workspaceId?: string | null;
  moduleKey: string;
  enabled: boolean;
  config?: Record<string, unknown> | null;
  actor?: string;
}): Promise<WorkspaceModuleDTO> {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const moduleKey = normalizeModuleKey(params.moduleKey);
  const config = params.config === undefined ? undefined : params.config;

  const existing = await prisma.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: { workspaceId, moduleKey },
    },
    select: { enabled: true },
  });

  const row = await prisma.workspaceModule.upsert({
    where: {
      workspaceId_moduleKey: { workspaceId, moduleKey },
    },
    create: {
      workspaceId,
      moduleKey,
      enabled: Boolean(params.enabled),
      config: (config ?? undefined) as never,
    },
    update: {
      enabled: Boolean(params.enabled),
      ...(config !== undefined ? { config: config === null ? Prisma.DbNull : (config as never) } : {}),
    },
  });

  moduleCache.set(cacheKey(workspaceId, moduleKey), {
    enabled: row.enabled,
    config: asConfigObject(row.config),
    expiresAt: Date.now() + CACHE_TTL_MS,
  });

  console.info(
    "[audit][workspace-module]",
    JSON.stringify({
      actor: params.actor || "system",
      workspaceId,
      moduleKey,
      prevEnabled: existing ? existing.enabled : null,
      nextEnabled: row.enabled,
      hasConfig: row.config !== null && row.config !== undefined,
      timestamp: row.updatedAt.toISOString(),
    })
  );

  return {
    workspaceId: row.workspaceId,
    moduleKey: row.moduleKey,
    enabled: row.enabled,
    config: asConfigObject(row.config),
    updatedAt: row.updatedAt.toISOString(),
  };
}
