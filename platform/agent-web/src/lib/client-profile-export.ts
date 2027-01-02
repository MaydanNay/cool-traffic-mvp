/**
 * Генераторы конфигураций для деплоя из единого профиля клиента.
 *
 * Формат `client.env` полностью совместим с установщиком `deploy/client/install.sh`
 * и валидатором `deploy/client/scripts/resolve-profiles.sh`.
 *
 * Все строковые значения в YAML сериализуются через JSON.stringify, чтобы
 * исключить любую YAML-инъекцию через спецсимволы или переносы строк.
 * В `client.env` удаляются переводы строк, а секреты остаются пустыми:
 * внутренние ключи `install.sh` генерирует сам, внешние заполняются на сервере.
 */

import {
  CLIENT_PRODUCT_CATALOG,
  CLIENT_PROFILE_VERSION,
  type ClientProfileData,
} from "@/lib/client-profile-schema";

export type ClientProfileExports = {
  projectsYaml: string;
  envTemplate: string;
  contractJson: string;
};

const DOCKER_PROFILE_ORDER = ["core", "sales-agent", "ads", "autopost"] as const;
const DOMAIN_RE =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const EMAIL_RE = /^[^@\s{}]+@[^@\s{}]+\.[^@\s{}]+$/;

function yamlStr(value: string): string {
  return JSON.stringify(value);
}

/** Удаляет переводы строк и лишние пробелы для безопасной подстановки в .env. */
function sanitizeEnvValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

/** Извлекает чистый домен (без протокола, пути и порта). */
function extractHostname(raw: string): string {
  const cleaned = sanitizeEnvValue(raw).toLowerCase();
  if (!cleaned) return "";
  const withoutProto = cleaned.replace(/^https?:\/\//, "");
  const hostPart = withoutProto.split(/[/?#]/, 1)[0]?.split(":", 1)[0]?.trim() ?? "";
  return DOMAIN_RE.test(hostPart) ? hostPart : "";
}

function isSafeEmail(raw: string): boolean {
  const cleaned = sanitizeEnvValue(raw);
  return Boolean(cleaned) && EMAIL_RE.test(cleaned);
}

function mapCrmTypeForCoolTraffic(
  crmType: ClientProfileData["channels"]["crmType"]
): "none" | "amocrm" | "bitrix24" {
  if (crmType === "amocrm") return "amocrm";
  if (crmType === "bitrix24") return "bitrix24";
  return "none";
}

/** Собирает реальные Docker Compose профили deploy/client/docker-compose.client.yml. */
export function collectDockerProfiles(profile: ClientProfileData): string[] {
  const selected = new Set(profile.products);
  const profiles = new Set<string>();

  const hasPlatformProduct = profile.products.some((p) => p !== "autopost");
  if (hasPlatformProduct) {
    profiles.add("core");
  }
  if (selected.has("sales_crm")) {
    profiles.add("sales-agent");
  }
  if (selected.has("ads_control")) {
    profiles.add("ads");
  }
  if (selected.has("autopost")) {
    profiles.add("autopost");
  }

  return DOCKER_PROFILE_ORDER.filter((p) => profiles.has(p));
}

/** Собирает уникальный отсортированный список WorkspaceModule для CLIENT_MODULES. */
export function collectClientModules(profile: ClientProfileData): string[] {
  const selected = new Set(profile.products);
  const modules = new Set<string>();
  for (const item of CLIENT_PRODUCT_CATALOG) {
    if (selected.has(item.key)) {
      for (const moduleKey of item.workspaceModules) {
        modules.add(moduleKey);
      }
    }
  }
  return Array.from(modules).sort();
}

/** Фрагмент для cool-traffic-mvp/projects.yaml (безопасное экранирование JSON-строками). */
export function buildCoolTrafficProjectYaml(
  workspaceId: string,
  profile: ClientProfileData
): string {
  const hasAds = profile.products.includes("ads_control");
  const lines: string[] = [
    "projects:",
    `  - project_id: ${yamlStr(workspaceId)}`,
    `    workspace_id: ${yamlStr(workspaceId)}`,
    `    name: ${yamlStr(profile.company.brandName || workspaceId)}`,
    `    currency: ${yamlStr(profile.company.currency)}`,
  ];

  if (profile.meta.adAccountId) {
    lines.push(`    meta_ad_account_id: ${yamlStr(profile.meta.adAccountId)}`);
  }
  if (profile.meta.pixelId) {
    lines.push(`    meta_pixel_id: ${yamlStr(profile.meta.pixelId)}`);
  }
  if (profile.meta.datasetId) {
    lines.push(`    meta_dataset_id: ${yamlStr(profile.meta.datasetId)}`);
  }
  if (profile.meta.wabaId) {
    lines.push(`    meta_waba_id: ${yamlStr(profile.meta.wabaId)}`);
  }
  if (profile.meta.igAccountId) {
    lines.push(`    meta_ig_account_id: ${yamlStr(profile.meta.igAccountId)}`);
  }
  if (profile.meta.igDatasetId) {
    lines.push(`    meta_ig_dataset_id: ${yamlStr(profile.meta.igDatasetId)}`);
  }
  if (profile.channels.telegramAlertChatId) {
    lines.push(`    telegram_chat_id: ${yamlStr(profile.channels.telegramAlertChatId)}`);
  }

  lines.push(
    `    crm_type: ${yamlStr(mapCrmTypeForCoolTraffic(profile.channels.crmType))}`,
    `    attribution_enabled: ${hasAds ? "true" : "false"}`,
    `    capi_enabled: ${hasAds ? "true" : "false"}`,
    "    features:",
    "      rnp: false",
    "      alerts: false",
    "      weekly_report: false",
    `      leads_webhook: ${hasAds ? "true" : "false"}`,
    `      attribution: ${hasAds ? "true" : "false"}`,
    `      capi: ${hasAds ? "true" : "false"}`,
    `      playbooks: ${hasAds ? "true" : "false"}`
  );

  return lines.join("\n") + "\n";
}

/**
 * Готовый файл `client.env` для установщика `deploy/client/install.sh`.
 * Секреты не подставляются — внутренние генерирует install.sh, внешние вводятся на сервере.
 */
export function buildClientEnvTemplate(
  workspaceId: string,
  profile: ClientProfileData
): string {
  const dockerProfiles = collectDockerProfiles(profile);
  const clientModules = collectClientModules(profile);
  const hasCore = dockerProfiles.includes("core");
  const hasAds = dockerProfiles.includes("ads");
  const hasAutopost = dockerProfiles.includes("autopost");
  const onlyAutopost = hasAutopost && !hasCore;
  const hasLlmProduct =
    profile.products.includes("sales_crm") ||
    profile.products.includes("sales_audit") ||
    profile.products.includes("ai_reputation") ||
    profile.products.includes("ai_audio");
  const hasVoice = profile.products.includes("ai_voice");
  const hasTelegram =
    hasAds ||
    Boolean(profile.channels.telegramChannel) ||
    Boolean(profile.channels.telegramAlertChatId);

  const safeWorkspace = sanitizeEnvValue(workspaceId) || "default";
  const brandName = sanitizeEnvValue(profile.company.brandName) || safeWorkspace;
  const timezone = sanitizeEnvValue(profile.company.timezone) || "Asia/Almaty";
  const safeLogo = sanitizeEnvValue(profile.company.logoUrl);
  const logoValue = /^(https:\/\/|\/(?!\/))/.test(safeLogo) ? safeLogo : "";

  const clientDomain =
    extractHostname(profile.domains.primaryDomain) ||
    extractHostname(profile.domains.salesDomain) ||
    extractHostname(profile.domains.adsDomain) ||
    extractHostname(profile.domains.reviewsDomain) ||
    "panel.example.kz";
  const autopostDomain =
    extractHostname(profile.domains.autopostDomain) || "post.example.kz";
  const contactEmail = isSafeEmail(profile.company.contactEmail)
    ? sanitizeEnvValue(profile.company.contactEmail)
    : "";
  const adminEmail = contactEmail || `admin@${clientDomain}`;

  const lines: string[] = [
    `# Готовый client.env для установщика deploy/client/install.sh`,
    `# Клиент: ${brandName} (workspaceId: ${safeWorkspace})`,
    `# Профили Docker: ${dockerProfiles.join(",") || "—"}`,
    `# Инструкция: положите client.env${hasAds ? " и projects.yaml" : ""} в deploy/client/ на сервере и запустите ./install.sh`,
  ];

  if (dockerProfiles.length === 0) {
    lines.push(
      "# Внимание: в профиле не выбран ни один продукт — выберите продукты или заполните CLIENT_PRESET / CLIENT_MODULES перед запуском install.sh."
    );
  }

  lines.push(
    "",
    "# ==============================================================================",
    "# 1. Бренд и домен клиента",
    "# ==============================================================================",
    `CLIENT_BRAND_NAME=${brandName}`,
    "CLIENT_BRAND_COLOR=orange",
    `CLIENT_BRAND_LOGO=${logoValue}`
  );

  if (hasCore) {
    lines.push(`CLIENT_DOMAIN=${clientDomain}`);
  }
  if (hasAutopost) {
    lines.push(`AUTOPOST_DOMAIN=${autopostDomain}`);
  }

  lines.push(
    `CADDY_ADMIN_EMAIL=${contactEmail}`,
    "CADDY_HTTP_ONLY=false",
    "CADDY_HTTP_PORT=80",
    "CADDY_HTTPS_PORT=443",
    "CADDY_AUTOPOST_HTTP_PORT=8080",
    `TZ=${timezone}`,
    "",
    "# ==============================================================================",
    "# 2. Состав решения (пакет или точечные модули)",
    "# ==============================================================================",
    `CLIENT_PRESET=${onlyAutopost ? "autopost" : ""}`,
    "CLIENT_PRODUCTS=",
    `CLIENT_MODULES=${clientModules.join(",")}`,
    `ENABLE_AUTOPOST=${hasAutopost ? "true" : "false"}`,
    "",
    "# ==============================================================================",
    "# 3. Вход администратора и внутренние секреты (пустые сгенерирует install.sh)",
    "# =============================================================================="
  );

  if (hasCore) {
    lines.push(
      `AGENT_ADMIN_EMAIL=${adminEmail}`,
      "AGENT_ADMIN_PASSWORD=",
      "POSTGRES_PASSWORD=",
      "JWT_SECRET=",
      "AGENT_ADMIN_SESSION_SECRET=",
      "AGENT_API_KEY="
    );
  }
  if (hasAds) {
    lines.push(
      "COOL_TRAFFIC_API_KEY=",
      `COOL_TRAFFIC_PROJECT_ID=${safeWorkspace}`,
      "MOCK_MODE=false",
      "DRY_RUN=false"
    );
  }
  if (hasAutopost) {
    lines.push(
      "AUTOPOST_DB_PASSWORD=",
      "AUTOPOST_JWT_SECRET=",
      "AUTOPOST_ENCRYPTION_KEY="
    );
  }

  lines.push(
    "",
    "# ==============================================================================",
    "# 4. Внешние ключи (заполнить вручную на сервере клиента)",
    "# =============================================================================="
  );

  if (hasAds) {
    lines.push(
      "# Meta Ads и Conversions API — заполнить вручную на сервере",
      "META_ACCESS_TOKEN=",
      "META_APP_SECRET="
    );
  }

  if (hasTelegram) {
    lines.push(
      "# Telegram — заполнить вручную на сервере",
      "TELEGRAM_BOT_TOKEN=",
      `TELEGRAM_CHAT_ID=${sanitizeEnvValue(profile.channels.telegramAlertChatId)}`
    );
  }

  if (hasLlmProduct) {
    lines.push(
      "# LLM-ключи — заполнить вручную на сервере",
      "OPENAI_API_KEY=",
      "OPENROUTER_API_KEY=",
      "ANTHROPIC_API_KEY="
    );
  }

  if (profile.channels.wazzupEnabled) {
    lines.push(
      "# Wazzup — заполнить вручную на сервере",
      "WAZZUP_API_KEY=",
      "WAZZUP_CHANNEL_ID=",
      "WAZZUP_WEBHOOK_SECRET="
    );
  }

  if (profile.channels.crmType === "amocrm") {
    lines.push(
      "# amoCRM — заполнить вручную на сервере",
      "AMO_ENABLED=true",
      `AMO_BASE_URL=${sanitizeEnvValue(profile.channels.amocrmDomain)}`,
      "AMO_LONG_LIVED_TOKEN=",
      "AMOCRM_WEBHOOK_SECRET="
    );
  }

  if (profile.channels.crmType === "bitrix24") {
    lines.push(
      "# Битрикс24 — заполнить вручную на сервере",
      "BITRIX24_ENABLED=true",
      `BITRIX24_WEBHOOK_URL=${sanitizeEnvValue(profile.channels.bitrixPortalUrl)}`,
      "BITRIX24_WEBHOOK_SECRET="
    );
  }

  if (hasVoice) {
    lines.push(
      "# AI-обзвон (mimora_voice) — заполнить вручную на сервере",
      "VOICE_SALES_URL=",
      "VOICE_SALES_API_KEY=",
      "VOICE_SALES_WEBHOOK_SECRET="
    );
  }

  if (profile.channels.googleCalendarId) {
    lines.push(
      "# Google Calendar",
      `GOOGLE_CALENDAR_ID=${sanitizeEnvValue(profile.channels.googleCalendarId)}`
    );
  }

  lines.push(
    "",
    "# ==============================================================================",
    "# 5. Образы GHCR",
    "# ==============================================================================",
    "IMAGE_REGISTRY=ghcr.io/maydannay",
    "IMAGE_TAG=latest",
    "ADS_IMAGE_TAG=latest",
    "AUTOPOST_IMAGE_TAG=latest",
    "GHCR_USERNAME=",
    "GHCR_TOKEN="
  );

  return lines.join("\n") + "\n";
}

export type ServiceContractPayload = {
  schemaVersion: number;
  workspaceId: string;
  updatedAt: string | null;
  company: ClientProfileData["company"];
  domains: ClientProfileData["domains"];
  products: ClientProfileData["products"];
  dockerProfiles: string[];
  meta: ClientProfileData["meta"];
  channels: ClientProfileData["channels"];
  clientNotes: string;
};

/**
 * Чистый JSON-контракт для других сервисов (без adminNotes, secretsChecklist и _invite).
 */
export function buildServiceContractPayload(
  workspaceId: string,
  profile: ClientProfileData,
  updatedAt: string | null
): ServiceContractPayload {
  return {
    schemaVersion: CLIENT_PROFILE_VERSION,
    workspaceId,
    updatedAt,
    company: profile.company,
    domains: profile.domains,
    products: profile.products,
    dockerProfiles: collectDockerProfiles(profile),
    meta: profile.meta,
    channels: profile.channels,
    clientNotes: profile.notes.clientNotes,
  };
}

export function buildClientProfileExports(
  workspaceId: string,
  profile: ClientProfileData,
  updatedAt: string | null
): ClientProfileExports {
  return {
    projectsYaml: buildCoolTrafficProjectYaml(workspaceId, profile),
    envTemplate: buildClientEnvTemplate(workspaceId, profile),
    contractJson: JSON.stringify(
      buildServiceContractPayload(workspaceId, profile, updatedAt),
      null,
      2
    ),
  };
}
