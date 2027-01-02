/**
 * Единый профиль клиента (Client Profile) для персональных внедрений.
 *
 * Хранится в существующей таблице WorkspaceModule под служебным ключом
 * "client_profile" (без миграций общей БД). Секреты и токены сюда НЕ пишутся:
 * здесь только публичные ID, домены, контакты, выбранные продукты и чек-лист
 * готовности секретов на сервере клиента.
 */

import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveRequestOrigin } from "@/lib/og-metadata";
import {
  CLIENT_PROFILE_MODULE_KEY,
  INTERNAL_WORKSPACE_STORAGE_KEYS,
  normalizeWorkspaceId,
  setWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

import {
  CLIENT_CRM_TYPES,
  CLIENT_CURRENCIES,
  CLIENT_PRODUCT_CATALOG,
  CLIENT_PRODUCT_KEYS,
  CLIENT_PROFILE_VERSION,
  MANAGED_PROFILE_MODULES,
  computeManagedModuleDiff,
  type AdminClientProfileDTO,
  type ClientCrmType,
  type ClientCurrency,
  type ClientProductCatalogItem,
  type ClientProductKey,
  type ClientProfileData,
  type ClientProfileInviteSummary,
  type ClientSecretsChecklist,
  type PublicClientProfileDTO,
  type PublicClientProfileData,
} from "@/lib/client-profile-schema";

export {
  CLIENT_CRM_TYPES,
  CLIENT_CURRENCIES,
  CLIENT_PRODUCT_CATALOG,
  CLIENT_PRODUCT_KEYS,
  CLIENT_PROFILE_VERSION,
  MANAGED_PROFILE_MODULES,
  computeManagedModuleDiff,
  type AdminClientProfileDTO,
  type ClientCrmType,
  type ClientCurrency,
  type ClientProductCatalogItem,
  type ClientProductKey,
  type ClientProfileData,
  type ClientProfileInviteSummary,
  type ClientSecretsChecklist,
  type PublicClientProfileDTO,
  type PublicClientProfileData,
};

export type ClientProfileInviteMeta = {
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastSubmittedAt: string | null;
  submissionsCount: number;
};

export type StoredClientProfileRecord = {
  schemaVersion: number;
  profile: ClientProfileData;
  _invite?: ClientProfileInviteMeta;
};

const PRODUCT_KEY_SET = new Set<string>(CLIENT_PRODUCT_KEYS);
const CURRENCY_SET = new Set<string>(CLIENT_CURRENCIES);
const CRM_TYPE_SET = new Set<string>(CLIENT_CRM_TYPES);

const HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const NUMERIC_ID_RE = /^\d{5,32}$/;
const TELEGRAM_CHAT_ID_RE = /^-?\d{5,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TIMEZONE_RE = /^[A-Za-z0-9_/+.-]{2,64}$/;
const PUBLIC_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

export function createEmptySecretsChecklist(): ClientSecretsChecklist {
  return {
    metaAccessToken: false,
    metaAppSecret: false,
    telegramBotToken: false,
    wazzupApiKey: false,
    voiceSalesApiKey: false,
  };
}

export function createDefaultClientProfile(workspaceId?: string): ClientProfileData {
  return {
    company: {
      brandName: workspaceId === "default" ? "MayDi" : "",
      legalName: "",
      niche: "",
      websiteUrl: "",
      logoUrl: "",
      city: "",
      timezone: "Asia/Almaty",
      currency: "KZT",
      contactName: "",
      contactPhone: "",
      contactTelegram: "",
      contactEmail: "",
    },
    domains: {
      primaryDomain: "",
      salesDomain: "",
      adsDomain: "",
      reviewsDomain: "",
      autopostDomain: "",
    },
    products: [],
    meta: {
      businessId: "",
      adAccountId: "",
      datasetId: "",
      pixelId: "",
      wabaId: "",
      igAccountId: "",
      igDatasetId: "",
      facebookPageUrl: "",
    },
    channels: {
      whatsappNumber: "",
      telegramChannel: "",
      telegramAlertChatId: "",
      wazzupEnabled: false,
      googleCalendarId: "",
      crmType: "maydi",
      amocrmDomain: "",
      bitrixPortalUrl: "",
    },
    notes: {
      clientNotes: "",
      adminNotes: "",
    },
    secretsChecklist: createEmptySecretsChecklist(),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function cleanString(
  raw: unknown,
  label: string,
  maxLen: number,
  errors: string[],
  opts?: { allowNewlines?: boolean }
): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    errors.push(`Поле «${label}» должно быть строкой`);
    return "";
  }
  const stripped = opts?.allowNewlines
    ? raw.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    : raw.replace(CONTROL_CHARS_RE, " ");
  const trimmed = stripped.trim();
  if (trimmed.length > maxLen) {
    errors.push(`Поле «${label}» не должно превышать ${maxLen} симв.`);
    return "";
  }
  return trimmed;
}

function cleanUrl(raw: unknown, label: string, errors: string[]): string {
  const val = cleanString(raw, label, 300, errors);
  if (!val) return "";
  let parsed: URL;
  try {
    parsed = new URL(val);
  } catch {
    errors.push(`Поле «${label}» должно быть корректной ссылкой http:// или https://`);
    return "";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    errors.push(`Поле «${label}» допускает только ссылки http:// или https://`);
    return "";
  }
  return parsed.toString();
}

function cleanHostname(raw: unknown, label: string, errors: string[]): string {
  const val = cleanString(raw, label, 200, errors);
  if (!val) return "";
  let candidate = val.toLowerCase();
  if (candidate.startsWith("https://")) {
    candidate = candidate.slice("https://".length);
  } else if (candidate.startsWith("http://")) {
    candidate = candidate.slice("http://".length);
  }
  if (candidate.endsWith("/")) {
    candidate = candidate.slice(0, -1);
  }
  if (!HOSTNAME_RE.test(candidate)) {
    errors.push(`Поле «${label}» должно содержать только домен, например app.company.kz`);
    return "";
  }
  return candidate;
}

function cleanMetaId(
  raw: unknown,
  label: string,
  errors: string[],
  stripActPrefix = false
): string {
  let val = cleanString(raw, label, 64, errors);
  if (!val) return "";
  if (stripActPrefix) {
    val = val.replace(/^act_/i, "");
  }
  if (!NUMERIC_ID_RE.test(val)) {
    errors.push(`Поле «${label}» должно содержать только цифры (5–32 знака)`);
    return "";
  }
  return val;
}

function cleanEmail(raw: unknown, label: string, errors: string[]): string {
  const val = cleanString(raw, label, 160, errors).toLowerCase();
  if (!val) return "";
  if (!EMAIL_RE.test(val)) {
    errors.push(`Поле «${label}» должно быть корректным email`);
    return "";
  }
  return val;
}

function cleanCalendarId(raw: unknown, label: string, errors: string[]): string {
  const val = cleanString(raw, label, 200, errors);
  if (!val) return "";
  if (/\s/.test(val)) {
    errors.push(`Поле «${label}» не должно содержать пробелов`);
    return "";
  }
  return val;
}

function cleanTelegramChatId(raw: unknown, label: string, errors: string[]): string {
  const val = cleanString(raw, label, 64, errors);
  if (!val) return "";
  if (!TELEGRAM_CHAT_ID_RE.test(val)) {
    errors.push(
      `Поле «${label}» должно быть числом (например, -1001234567890)`
    );
    return "";
  }
  return val;
}

/** Определяет продукты на основе реально включённых в БД модулей WorkspaceModule. */
export function inferProductsFromEnabledModules(
  enabledModuleKeys: Iterable<string>
): ClientProductKey[] {
  const enabledSet = new Set(enabledModuleKeys);
  const inferred: ClientProductKey[] = [];
  for (const item of CLIENT_PRODUCT_CATALOG) {
    if (
      item.workspaceModules.length > 0 &&
      item.workspaceModules.some((mk) => enabledSet.has(mk))
    ) {
      inferred.push(item.key);
    }
  }
  return inferred;
}

function cleanBoolean(raw: unknown, fallback = false): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

export function validateClientProfileInput(
  raw: unknown,
  opts: { mode: "admin" | "public"; fallbackWorkspaceId?: string }
): { ok: true; data: ClientProfileData } | { ok: false; error: string; errors: string[] } {
  const root = asRecord(raw);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      error: "Ожидается JSON-объект профиля клиента",
      errors: ["Ожидается JSON-объект профиля клиента"],
    };
  }

  const errors: string[] = [];
  const base = createDefaultClientProfile(opts.fallbackWorkspaceId);
  const company = asRecord(root.company);
  const domains = asRecord(root.domains);
  const meta = asRecord(root.meta);
  const channels = asRecord(root.channels);
  const notes = asRecord(root.notes);
  const secrets = asRecord(root.secretsChecklist);

  const tzRaw = cleanString(company.timezone, "Часовой пояс", 64, errors) || base.company.timezone;
  if (!TIMEZONE_RE.test(tzRaw)) {
    errors.push("Поле «Часовой пояс» указано некорректно (например, Asia/Almaty)");
  }

  const curRaw =
    cleanString(company.currency, "Валюта", 8, errors).toUpperCase() || base.company.currency;
  const currency: ClientCurrency = CURRENCY_SET.has(curRaw)
    ? (curRaw as ClientCurrency)
    : (() => {
        errors.push("Валюта должна быть одной из: KZT, USD, RUB");
        return base.company.currency;
      })();

  const crmRaw =
    cleanString(channels.crmType, "CRM-система", 24, errors).toLowerCase() ||
    base.channels.crmType;
  const crmType: ClientCrmType = CRM_TYPE_SET.has(crmRaw)
    ? (crmRaw as ClientCrmType)
    : (() => {
        errors.push("CRM-система должна быть одной из: maydi, amocrm, bitrix24, none");
        return base.channels.crmType;
      })();

  const products: ClientProductKey[] = [];
  if (root.products !== undefined) {
    if (!Array.isArray(root.products)) {
      errors.push("Список продуктов должен быть массивом");
    } else {
      const seen = new Set<string>();
      for (const item of root.products) {
        if (typeof item !== "string" || !PRODUCT_KEY_SET.has(item)) {
          errors.push("Выбран неизвестный продукт в списке решений");
          break;
        }
        if (!seen.has(item)) {
          seen.add(item);
          products.push(item as ClientProductKey);
        }
      }
    }
  }

  // В публичной анкете клиент присылает clientNotes на верхнем уровне или внутри notes
  const clientNotesRaw =
    notes.clientNotes !== undefined ? notes.clientNotes : root.clientNotes;

  const data: ClientProfileData = {
    company: {
      brandName: cleanString(company.brandName, "Название бренда", 120, errors),
      legalName: cleanString(company.legalName, "Юридическое название", 160, errors),
      niche: cleanString(company.niche, "Ниша бизнеса", 160, errors),
      websiteUrl: cleanUrl(company.websiteUrl, "Сайт компании", errors),
      logoUrl: cleanUrl(company.logoUrl, "Ссылка на логотип", errors),
      city: cleanString(company.city, "Город", 100, errors),
      timezone: tzRaw,
      currency,
      contactName: cleanString(company.contactName, "Контактное лицо", 120, errors),
      contactPhone: cleanString(company.contactPhone, "Телефон контакта", 40, errors),
      contactTelegram: cleanString(company.contactTelegram, "Telegram контакта", 80, errors),
      contactEmail: cleanEmail(company.contactEmail, "Email контакта", errors),
    },
    domains: {
      primaryDomain: cleanHostname(domains.primaryDomain, "Основной домен", errors),
      salesDomain: cleanHostname(domains.salesDomain, "Домен отдела продаж", errors),
      adsDomain: cleanHostname(domains.adsDomain, "Домен рекламы и аналитики", errors),
      reviewsDomain: cleanHostname(domains.reviewsDomain, "Домен AI-репутации", errors),
      autopostDomain: cleanHostname(domains.autopostDomain, "Домен автопостинга", errors),
    },
    products,
    meta: {
      businessId: cleanMetaId(meta.businessId, "Meta Business ID", errors),
      adAccountId: cleanMetaId(meta.adAccountId, "Meta Ad Account ID", errors, true),
      datasetId: cleanMetaId(meta.datasetId, "Meta Dataset ID", errors),
      pixelId: cleanMetaId(meta.pixelId, "Meta Pixel ID", errors),
      wabaId: cleanMetaId(meta.wabaId, "WhatsApp Business Account ID (WABA)", errors),
      igAccountId: cleanMetaId(meta.igAccountId, "Instagram Business Account ID", errors),
      igDatasetId: cleanMetaId(meta.igDatasetId, "Instagram Dataset ID", errors),
      facebookPageUrl: cleanUrl(meta.facebookPageUrl, "Страница Facebook", errors),
    },
    channels: {
      whatsappNumber: cleanString(channels.whatsappNumber, "Номер WhatsApp", 40, errors),
      telegramChannel: cleanString(channels.telegramChannel, "Telegram-канал", 120, errors),
      telegramAlertChatId: cleanTelegramChatId(
        channels.telegramAlertChatId,
        "ID чата Telegram для уведомлений",
        errors
      ),
      wazzupEnabled: cleanBoolean(channels.wazzupEnabled, false),
      googleCalendarId: cleanCalendarId(
        channels.googleCalendarId,
        "ID Google Календаря",
        errors
      ),
      crmType,
      amocrmDomain: cleanHostname(channels.amocrmDomain, "Домен amoCRM", errors),
      bitrixPortalUrl: cleanUrl(channels.bitrixPortalUrl, "Портал Битрикс24", errors),
    },
    notes: {
      clientNotes: cleanString(clientNotesRaw, "Комментарий клиента", 2000, errors, {
        allowNewlines: true,
      }),
      // В публичном режиме внутренние заметки и чек-лист секретов игнорируем
      adminNotes:
        opts.mode === "admin"
          ? cleanString(notes.adminNotes, "Заметки команды", 2000, errors, {
              allowNewlines: true,
            })
          : "",
    },
    secretsChecklist:
      opts.mode === "admin"
        ? {
            metaAccessToken: cleanBoolean(secrets.metaAccessToken, false),
            metaAppSecret: cleanBoolean(secrets.metaAppSecret, false),
            telegramBotToken: cleanBoolean(secrets.telegramBotToken, false),
            wazzupApiKey: cleanBoolean(secrets.wazzupApiKey, false),
            voiceSalesApiKey: cleanBoolean(secrets.voiceSalesApiKey, false),
          }
        : createEmptySecretsChecklist(),
  };

  if (errors.length > 0) {
    return {
      ok: false,
      error: errors[0],
      errors,
    };
  }
  return { ok: true, data };
}

function hashInviteToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(aHex) || !/^[a-f0-9]{64}$/i.test(bHex)) {
    return false;
  }
  const aBuf = Buffer.from(aHex, "hex");
  const bBuf = Buffer.from(bHex, "hex");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/** Безопасно разбирает одно поле при чтении из JSONB: битое значение откатывает только это поле. */
function recoverField<T>(fn: (localErrors: string[]) => T, fallback: T): T {
  const localErrors: string[] = [];
  const val = fn(localErrors);
  return localErrors.length > 0 ? fallback : val;
}

function recoverProfileFromJson(
  rawProfile: unknown,
  workspaceId: string
): ClientProfileData {
  const root = asRecord(rawProfile);
  const base = createDefaultClientProfile(workspaceId);
  const company = asRecord(root.company);
  const domains = asRecord(root.domains);
  const meta = asRecord(root.meta);
  const channels = asRecord(root.channels);
  const notes = asRecord(root.notes);
  const secrets = asRecord(root.secretsChecklist);

  const products: ClientProductKey[] = [];
  if (Array.isArray(root.products)) {
    const seen = new Set<string>();
    for (const item of root.products) {
      if (typeof item === "string" && PRODUCT_KEY_SET.has(item) && !seen.has(item)) {
        seen.add(item);
        products.push(item as ClientProductKey);
      }
    }
  }

  return {
    company: {
      brandName: recoverField(
        (e) => cleanString(company.brandName, "Название бренда", 120, e),
        base.company.brandName
      ),
      legalName: recoverField(
        (e) => cleanString(company.legalName, "Юридическое название", 160, e),
        base.company.legalName
      ),
      niche: recoverField(
        (e) => cleanString(company.niche, "Ниша бизнеса", 160, e),
        base.company.niche
      ),
      websiteUrl: recoverField(
        (e) => cleanUrl(company.websiteUrl, "Сайт компании", e),
        base.company.websiteUrl
      ),
      logoUrl: recoverField(
        (e) => cleanUrl(company.logoUrl, "Ссылка на логотип", e),
        base.company.logoUrl
      ),
      city: recoverField(
        (e) => cleanString(company.city, "Город", 100, e),
        base.company.city
      ),
      timezone: recoverField((e) => {
        const val = cleanString(company.timezone, "Часовой пояс", 64, e) || base.company.timezone;
        if (!TIMEZONE_RE.test(val)) e.push("bad tz");
        return val;
      }, base.company.timezone),
      currency: recoverField((e) => {
        const val = cleanString(company.currency, "Валюта", 8, e).toUpperCase();
        if (!CURRENCY_SET.has(val)) {
          e.push("bad cur");
          return base.company.currency;
        }
        return val as ClientCurrency;
      }, base.company.currency),
      contactName: recoverField(
        (e) => cleanString(company.contactName, "Контактное лицо", 120, e),
        base.company.contactName
      ),
      contactPhone: recoverField(
        (e) => cleanString(company.contactPhone, "Телефон контакта", 40, e),
        base.company.contactPhone
      ),
      contactTelegram: recoverField(
        (e) => cleanString(company.contactTelegram, "Telegram контакта", 80, e),
        base.company.contactTelegram
      ),
      contactEmail: recoverField(
        (e) => cleanEmail(company.contactEmail, "Email контакта", e),
        base.company.contactEmail
      ),
    },
    domains: {
      primaryDomain: recoverField(
        (e) => cleanHostname(domains.primaryDomain, "Основной домен", e),
        base.domains.primaryDomain
      ),
      salesDomain: recoverField(
        (e) => cleanHostname(domains.salesDomain, "Домен отдела продаж", e),
        base.domains.salesDomain
      ),
      adsDomain: recoverField(
        (e) => cleanHostname(domains.adsDomain, "Домен рекламы и аналитики", e),
        base.domains.adsDomain
      ),
      reviewsDomain: recoverField(
        (e) => cleanHostname(domains.reviewsDomain, "Домен AI-репутации", e),
        base.domains.reviewsDomain
      ),
      autopostDomain: recoverField(
        (e) => cleanHostname(domains.autopostDomain, "Домен автопостинга", e),
        base.domains.autopostDomain
      ),
    },
    products,
    meta: {
      businessId: recoverField(
        (e) => cleanMetaId(meta.businessId, "Meta Business ID", e),
        base.meta.businessId
      ),
      adAccountId: recoverField(
        (e) => cleanMetaId(meta.adAccountId, "Meta Ad Account ID", e, true),
        base.meta.adAccountId
      ),
      datasetId: recoverField(
        (e) => cleanMetaId(meta.datasetId, "Meta Dataset ID", e),
        base.meta.datasetId
      ),
      pixelId: recoverField(
        (e) => cleanMetaId(meta.pixelId, "Meta Pixel ID", e),
        base.meta.pixelId
      ),
      wabaId: recoverField(
        (e) => cleanMetaId(meta.wabaId, "WhatsApp Business Account ID (WABA)", e),
        base.meta.wabaId
      ),
      igAccountId: recoverField(
        (e) => cleanMetaId(meta.igAccountId, "Instagram Business Account ID", e),
        base.meta.igAccountId
      ),
      igDatasetId: recoverField(
        (e) => cleanMetaId(meta.igDatasetId, "Instagram Dataset ID", e),
        base.meta.igDatasetId
      ),
      facebookPageUrl: recoverField(
        (e) => cleanUrl(meta.facebookPageUrl, "Страница Facebook", e),
        base.meta.facebookPageUrl
      ),
    },
    channels: {
      whatsappNumber: recoverField(
        (e) => cleanString(channels.whatsappNumber, "Номер WhatsApp", 40, e),
        base.channels.whatsappNumber
      ),
      telegramChannel: recoverField(
        (e) => cleanString(channels.telegramChannel, "Telegram-канал", 120, e),
        base.channels.telegramChannel
      ),
      telegramAlertChatId: recoverField(
        (e) =>
          cleanTelegramChatId(
            channels.telegramAlertChatId,
            "ID чата Telegram для уведомлений",
            e
          ),
        base.channels.telegramAlertChatId
      ),
      wazzupEnabled: cleanBoolean(channels.wazzupEnabled, false),
      googleCalendarId: recoverField(
        (e) => cleanCalendarId(channels.googleCalendarId, "ID Google Календаря", e),
        base.channels.googleCalendarId
      ),
      crmType: recoverField((e) => {
        const val = cleanString(channels.crmType, "CRM-система", 24, e).toLowerCase();
        if (!CRM_TYPE_SET.has(val)) {
          e.push("bad crm");
          return base.channels.crmType;
        }
        return val as ClientCrmType;
      }, base.channels.crmType),
      amocrmDomain: recoverField(
        (e) => cleanHostname(channels.amocrmDomain, "Домен amoCRM", e),
        base.channels.amocrmDomain
      ),
      bitrixPortalUrl: recoverField(
        (e) => cleanUrl(channels.bitrixPortalUrl, "Портал Битрикс24", e),
        base.channels.bitrixPortalUrl
      ),
    },
    notes: {
      clientNotes: recoverField(
        (e) =>
          cleanString(notes.clientNotes, "Комментарий клиента", 2000, e, {
            allowNewlines: true,
          }),
        base.notes.clientNotes
      ),
      adminNotes: recoverField(
        (e) =>
          cleanString(notes.adminNotes, "Заметки команды", 2000, e, {
            allowNewlines: true,
          }),
        base.notes.adminNotes
      ),
    },
    secretsChecklist: {
      metaAccessToken: cleanBoolean(secrets.metaAccessToken, false),
      metaAppSecret: cleanBoolean(secrets.metaAppSecret, false),
      telegramBotToken: cleanBoolean(secrets.telegramBotToken, false),
      wazzupApiKey: cleanBoolean(secrets.wazzupApiKey, false),
      voiceSalesApiKey: cleanBoolean(secrets.voiceSalesApiKey, false),
    },
  };
}

function parseStoredRecord(
  rawConfig: unknown,
  workspaceId: string
): StoredClientProfileRecord {
  const rec = asRecord(rawConfig);
  const profile = recoverProfileFromJson(rec.profile ?? {}, workspaceId);

  let invite: ClientProfileInviteMeta | undefined;
  const inv = asRecord(rec._invite);
  if (
    typeof inv.tokenHash === "string" &&
    /^[a-f0-9]{64}$/i.test(inv.tokenHash) &&
    typeof inv.createdAt === "string" &&
    typeof inv.expiresAt === "string"
  ) {
    invite = {
      tokenHash: inv.tokenHash.toLowerCase(),
      createdAt: inv.createdAt,
      expiresAt: inv.expiresAt,
      revokedAt: typeof inv.revokedAt === "string" ? inv.revokedAt : null,
      lastSubmittedAt:
        typeof inv.lastSubmittedAt === "string" ? inv.lastSubmittedAt : null,
      submissionsCount:
        typeof inv.submissionsCount === "number" && Number.isFinite(inv.submissionsCount)
          ? Math.max(0, Math.floor(inv.submissionsCount))
          : 0,
    };
  }

  return {
    schemaVersion:
      typeof rec.schemaVersion === "number" ? rec.schemaVersion : CLIENT_PROFILE_VERSION,
    profile,
    ...(invite ? { _invite: invite } : {}),
  };
}

export function summarizeInvite(
  invite?: ClientProfileInviteMeta,
  nowMs = Date.now()
): ClientProfileInviteSummary {
  if (!invite) {
    return {
      active: false,
      createdAt: null,
      expiresAt: null,
      revokedAt: null,
      lastSubmittedAt: null,
      submissionsCount: 0,
    };
  }
  const expiresMs = Date.parse(invite.expiresAt);
  const active =
    !invite.revokedAt && Number.isFinite(expiresMs) && expiresMs > nowMs;
  return {
    active,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    revokedAt: invite.revokedAt,
    lastSubmittedAt: invite.lastSubmittedAt,
    submissionsCount: invite.submissionsCount,
  };
}

export function toPublicClientProfile(
  profile: ClientProfileData,
  invite: ClientProfileInviteMeta
): PublicClientProfileDTO {
  const { notes, secretsChecklist: _unused, ...rest } = profile;
  void _unused;
  return {
    brandTitle: profile.company.brandName || "Анкета подключения",
    profile: {
      ...rest,
      clientNotes: notes.clientNotes,
    },
    lastSubmittedAt: invite.lastSubmittedAt,
    expiresAt: invite.expiresAt,
  };
}

type ProfileTxClient = {
  workspaceModule: Pick<typeof prisma.workspaceModule, "findUnique" | "findMany" | "upsert">;
};

/** Выполняет read-modify-write профиля атомарно внутри транзакции БД. */
async function runInProfileTx<T>(
  fn: (db: ProfileTxClient) => Promise<T>
): Promise<T> {
  const txFn = (prisma as unknown as {
    $transaction?: <R>(cb: (tx: ProfileTxClient) => Promise<R>) => Promise<R>;
  }).$transaction;
  if (typeof txFn === "function") {
    return txFn.call(prisma, async (tx) => fn(tx)) as Promise<T>;
  }
  return fn(prisma);
}

async function persistStoredRecord(
  db: ProfileTxClient,
  workspaceId: string,
  record: StoredClientProfileRecord
) {
  return db.workspaceModule.upsert({
    where: {
      workspaceId_moduleKey: {
        workspaceId,
        moduleKey: CLIENT_PROFILE_MODULE_KEY,
      },
    },
    create: {
      workspaceId,
      moduleKey: CLIENT_PROFILE_MODULE_KEY,
      enabled: true,
      config: record as unknown as Prisma.InputJsonValue,
    },
    update: {
      enabled: true,
      config: record as unknown as Prisma.InputJsonValue,
    },
  });
}

export async function getAdminClientProfile(
  workspaceIdRaw?: string | null
): Promise<AdminClientProfileDTO> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const row = await prisma.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: {
        workspaceId,
        moduleKey: CLIENT_PROFILE_MODULE_KEY,
      },
    },
  });

  if (!row) {
    const baseProfile = createDefaultClientProfile(workspaceId);
    const activeRows = await prisma.workspaceModule.findMany({
      where: { workspaceId, enabled: true },
      select: { moduleKey: true },
    });
    const activeKeys = activeRows
      .map((r) => r.moduleKey)
      .filter((k) => !INTERNAL_WORKSPACE_STORAGE_KEYS.has(k));
    baseProfile.products = inferProductsFromEnabledModules(activeKeys);

    return {
      workspaceId,
      exists: false,
      updatedAt: null,
      profile: baseProfile,
      inviteSummary: summarizeInvite(undefined),
    };
  }

  const stored = parseStoredRecord(row.config, workspaceId);
  return {
    workspaceId,
    exists: true,
    updatedAt: row.updatedAt.toISOString(),
    profile: stored.profile,
    inviteSummary: summarizeInvite(stored._invite),
  };
}

export async function saveAdminClientProfile(params: {
  workspaceId?: string | null;
  input: unknown;
  actor?: string;
}): Promise<
  | { ok: true; dto: AdminClientProfileDTO }
  | { ok: false; status: number; error: string; errors?: string[] }
> {
  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(params.workspaceId);
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : "Некорректный workspaceId",
    };
  }

  const validated = validateClientProfileInput(params.input, {
    mode: "admin",
    fallbackWorkspaceId: workspaceId,
  });
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      error: validated.error,
      errors: validated.errors,
    };
  }

  const { saved, nextRecord } = await runInProfileTx(async (db) => {
    const existing = await db.workspaceModule.findUnique({
      where: {
        workspaceId_moduleKey: {
          workspaceId,
          moduleKey: CLIENT_PROFILE_MODULE_KEY,
        },
      },
    });
    const existingRecord = existing
      ? parseStoredRecord(existing.config, workspaceId)
      : undefined;

    const record: StoredClientProfileRecord = {
      schemaVersion: CLIENT_PROFILE_VERSION,
      profile: validated.data,
      ...(existingRecord?._invite ? { _invite: existingRecord._invite } : {}),
    };

    const row = await persistStoredRecord(db, workspaceId, record);
    return { saved: row, nextRecord: record };
  });

  // Логируем только служебные метаданные без PII и секретов
  console.info(
    "[audit][client-profile]",
    JSON.stringify({
      action: "save_admin",
      actor: params.actor || "system",
      workspaceId,
      productsCount: validated.data.products.length,
      timestamp: saved.updatedAt.toISOString(),
    })
  );

  return {
    ok: true,
    dto: {
      workspaceId,
      exists: true,
      updatedAt: saved.updatedAt.toISOString(),
      profile: validated.data,
      inviteSummary: summarizeInvite(nextRecord._invite),
    },
  };
}

export async function createClientProfileInvite(params: {
  workspaceId?: string | null;
  actor?: string;
  ttlDays?: number;
}): Promise<
  | {
      ok: true;
      rawToken: string;
      expiresAt: string;
      inviteSummary: ClientProfileInviteSummary;
    }
  | { ok: false; status: number; error: string }
> {
  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(params.workspaceId);
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : "Некорректный workspaceId",
    };
  }

  const ttlDays = Math.min(30, Math.max(1, Math.floor(params.ttlDays ?? 7)));
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  const expires = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);

  const invite = await runInProfileTx(async (db) => {
    const existing = await db.workspaceModule.findUnique({
      where: {
        workspaceId_moduleKey: {
          workspaceId,
          moduleKey: CLIENT_PROFILE_MODULE_KEY,
        },
      },
    });
    const stored = existing
      ? parseStoredRecord(existing.config, workspaceId)
      : {
          schemaVersion: CLIENT_PROFILE_VERSION,
          profile: createDefaultClientProfile(workspaceId),
        };

    const nextInvite: ClientProfileInviteMeta = {
      tokenHash: hashInviteToken(rawToken),
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      revokedAt: null,
      lastSubmittedAt: stored._invite?.lastSubmittedAt ?? null,
      submissionsCount: stored._invite?.submissionsCount ?? 0,
    };

    await persistStoredRecord(db, workspaceId, {
      ...stored,
      _invite: nextInvite,
    });
    return nextInvite;
  });

  console.info(
    "[audit][client-profile]",
    JSON.stringify({
      action: "create_invite",
      actor: params.actor || "system",
      workspaceId,
      expiresAt: invite.expiresAt,
      timestamp: now.toISOString(),
    })
  );

  return {
    ok: true,
    rawToken,
    expiresAt: invite.expiresAt,
    inviteSummary: summarizeInvite(invite, now.getTime()),
  };
}

export async function revokeClientProfileInvite(params: {
  workspaceId?: string | null;
  actor?: string;
}): Promise<
  | { ok: true; inviteSummary: ClientProfileInviteSummary }
  | { ok: false; status: number; error: string }
> {
  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(params.workspaceId);
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : "Некорректный workspaceId",
    };
  }

  const nowIso = new Date().toISOString();
  const nextInvite = await runInProfileTx(async (db) => {
    const existing = await db.workspaceModule.findUnique({
      where: {
        workspaceId_moduleKey: {
          workspaceId,
          moduleKey: CLIENT_PROFILE_MODULE_KEY,
        },
      },
    });
    if (!existing) return undefined;

    const stored = parseStoredRecord(existing.config, workspaceId);
    if (!stored._invite) return undefined;

    const updatedInvite: ClientProfileInviteMeta = {
      ...stored._invite,
      revokedAt: nowIso,
    };

    await persistStoredRecord(db, workspaceId, {
      ...stored,
      _invite: updatedInvite,
    });
    return updatedInvite;
  });

  if (!nextInvite) {
    return { ok: true, inviteSummary: summarizeInvite(undefined) };
  }

  console.info(
    "[audit][client-profile]",
    JSON.stringify({
      action: "revoke_invite",
      actor: params.actor || "system",
      workspaceId,
      timestamp: nowIso,
    })
  );

  return {
    ok: true,
    inviteSummary: summarizeInvite(nextInvite),
  };
}

export async function applyClientProfileModules(params: {
  workspaceId?: string | null;
  actor?: string;
}): Promise<
  | { ok: true; applied: Array<{ moduleKey: string; enabled: boolean }> }
  | { ok: false; status: number; error: string }
> {
  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(params.workspaceId);
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : "Некорректный workspaceId",
    };
  }

  const dto = await getAdminClientProfile(workspaceId);
  if (dto.profile.products.length === 0) {
    return {
      ok: false,
      status: 400,
      error:
        "Сначала выберите хотя бы один продукт в профиле, чтобы не отключить все модули случайно",
    };
  }

  const { toEnable } = computeManagedModuleDiff(dto.profile.products);
  const enabledKeys = new Set<string>(toEnable);

  const applied: Array<{ moduleKey: string; enabled: boolean }> = [];
  for (const moduleKey of MANAGED_PROFILE_MODULES) {
    const enabled = enabledKeys.has(moduleKey);
    await setWorkspaceModuleEnabled({
      workspaceId,
      moduleKey,
      enabled,
      actor: params.actor || "client-profile",
    });
    applied.push({ moduleKey, enabled });
  }

  return { ok: true, applied };
}

async function findRecordByInviteToken(
  rawToken: string,
  db: ProfileTxClient = prisma
): Promise<
  | {
      ok: true;
      workspaceId: string;
      stored: StoredClientProfileRecord;
      invite: ClientProfileInviteMeta;
    }
  | { ok: false; status: number; error: string }
> {
  const token = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!PUBLIC_TOKEN_RE.test(token)) {
    return { ok: false, status: 404, error: "Ссылка недействительна или устарела" };
  }

  const targetHash = hashInviteToken(token);
  const rows = await db.workspaceModule.findMany({
    where: { moduleKey: CLIENT_PROFILE_MODULE_KEY },
  });

  let matched: {
    workspaceId: string;
    stored: StoredClientProfileRecord;
    invite: ClientProfileInviteMeta;
  } | null = null;

  for (const row of rows) {
    const stored = parseStoredRecord(row.config, row.workspaceId);
    if (!stored._invite) continue;
    if (timingSafeHexEqual(targetHash, stored._invite.tokenHash)) {
      matched = {
        workspaceId: row.workspaceId,
        stored,
        invite: stored._invite,
      };
      break;
    }
  }

  if (!matched) {
    return { ok: false, status: 404, error: "Ссылка недействительна или устарела" };
  }

  const summary = summarizeInvite(matched.invite);
  if (!summary.active) {
    return { ok: false, status: 410, error: "Срок действия ссылки истёк или она отозвана" };
  }

  return { ok: true, ...matched };
}

export async function getPublicClientProfileByToken(
  rawToken: string
): Promise<
  | { ok: true; data: PublicClientProfileDTO }
  | { ok: false; status: number; error: string }
> {
  const found = await findRecordByInviteToken(rawToken);
  if (!found.ok) return found;
  return {
    ok: true,
    data: toPublicClientProfile(found.stored.profile, found.invite),
  };
}

export async function submitPublicClientProfileByToken(
  rawToken: string,
  rawInput: unknown
): Promise<
  | { ok: true; data: PublicClientProfileDTO }
  | { ok: false; status: number; error: string; errors?: string[] }
> {
  const txResult = await runInProfileTx(async (db) => {
    const found = await findRecordByInviteToken(rawToken, db);
    if (!found.ok) return found;

    const validated = validateClientProfileInput(rawInput, {
      mode: "public",
      fallbackWorkspaceId: found.workspaceId,
    });
    if (!validated.ok) {
      return {
        ok: false as const,
        status: 400,
        error: validated.error,
        errors: validated.errors,
      };
    }

    // Сохраняем внутренние заметки и чек-лист секретов команды нетронутыми
    const mergedProfile: ClientProfileData = {
      ...validated.data,
      notes: {
        clientNotes: validated.data.notes.clientNotes,
        adminNotes: found.stored.profile.notes.adminNotes,
      },
      secretsChecklist: found.stored.profile.secretsChecklist,
    };

    const nowIso = new Date().toISOString();
    const nextInvite: ClientProfileInviteMeta = {
      ...found.invite,
      lastSubmittedAt: nowIso,
      submissionsCount: found.invite.submissionsCount + 1,
    };

    await persistStoredRecord(db, found.workspaceId, {
      schemaVersion: CLIENT_PROFILE_VERSION,
      profile: mergedProfile,
      _invite: nextInvite,
    });

    return {
      ok: true as const,
      workspaceId: found.workspaceId,
      mergedProfile,
      nextInvite,
      nowIso,
    };
  });

  if (!txResult.ok) return txResult;

  console.info(
    "[audit][client-profile]",
    JSON.stringify({
      action: "submit_public",
      workspaceId: txResult.workspaceId,
      submissionsCount: txResult.nextInvite.submissionsCount,
      timestamp: txResult.nowIso,
    })
  );

  return {
    ok: true,
    data: toPublicClientProfile(txResult.mergedProfile, txResult.nextInvite),
  };
}

/* ---------- Rate limiting для публичной анкеты (sliding window) ---------- */

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQUESTS = 20;
const rateBuckets = new Map<string, number[]>();

export function checkPublicClientProfileRateLimit(
  key: string,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  const cutoff = nowMs - RATE_WINDOW_MS;
  if (rateBuckets.size > 2000) {
    for (const [k, list] of rateBuckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) rateBuckets.delete(k);
      else rateBuckets.set(k, fresh);
    }
  }
  const existing = (rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
  if (existing.length >= RATE_MAX_REQUESTS) {
    const oldest = existing[0] ?? nowMs;
    const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - nowMs) / 1000));
    rateBuckets.set(key, existing);
    return { allowed: false, retryAfterSec };
  }
  existing.push(nowMs);
  rateBuckets.set(key, existing);
  return { allowed: true, retryAfterSec: 0 };
}

export function resetPublicClientProfileRateLimitForTests(): void {
  rateBuckets.clear();
}

/* ---------- Same-origin проверка для cookie-авторизованных мутаций ---------- */

function extractHostnamePort(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return null;
  }
}

export function verifyAdminSameOrigin(
  request: Request,
  authActor?: string
): { ok: true } | { ok: false; status: number; error: string } {
  // Пропускаем проверку ТОЛЬКО если запрос реально авторизован серверным ключом Platform Admin
  if (authActor === "platform-api-key") {
    return { ok: true };
  }

  const expectedHost = (
    request.headers.get("host") ||
    resolveRequestOrigin(request.headers).host ||
    ""
  )
    .trim()
    .toLowerCase();
  if (!expectedHost) {
    return { ok: true };
  }

  const originHeader = request.headers.get("origin")?.trim();
  if (originHeader) {
    if (originHeader.toLowerCase() === "null") {
      return { ok: false, status: 403, error: "Запрос с чужого источника отклонён" };
    }
    const originHost = extractHostnamePort(originHeader);
    if (!originHost || originHost !== expectedHost) {
      return { ok: false, status: 403, error: "Запрос с чужого источника отклонён" };
    }
    return { ok: true };
  }

  const refererHeader = request.headers.get("referer")?.trim();
  if (refererHeader) {
    const refererHost = extractHostnamePort(refererHeader);
    if (!refererHost || refererHost !== expectedHost) {
      return { ok: false, status: 403, error: "Запрос с чужого источника отклонён" };
    }
  }

  return { ok: true };
}
