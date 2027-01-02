import { getCoolTrafficConfig } from "@/lib/cool-traffic-client";
import { getConfiguredAdminEmail, type PasswordSession } from "@/lib/password-auth";
import {
  isPlatformAdminAuthConfigured,
  isPlatformAdminSession,
} from "@/lib/platform-admin-auth";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_WORKSPACE_ID,
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
  resolveConfiguredAutopostUrl,
  sanitizeAutopostUrl,
} from "@/lib/workspace-modules";

export type WorkspaceRole = "admin" | "manager" | "viewer";

export type SalesModuleAccess = {
  enabled: boolean;
  crm: boolean;
  aiSeller: boolean;
  salesAudit: boolean;
  voiceSales: boolean;
  analytics: boolean;
};

export type WorkspaceProductAccess = {
  sales: SalesModuleAccess;
  reputation: {
    enabled: boolean;
  };
  audio: {
    enabled: boolean;
  };
  team: {
    enabled: boolean;
    telegramTracker: boolean;
    googleCalendar: boolean;
  };
  ads: {
    enabled: boolean;
    bridge: boolean;
  };
  analytics: {
    enabled: boolean;
    capiSync: boolean;
    bridge: boolean;
  };
  autopost: {
    enabled: boolean;
    url: string | null;
  };
};

export type ActiveProductEntry = {
  key: "sales" | "team" | "ads" | "analytics" | "reputation" | "audio" | "autopost";
  href: string;
};

export type ResolvedUserWorkspace =
  | {
      ok: true;
      workspaceId: string;
      role: WorkspaceRole;
      actorId: string;
      isPlatformAdmin: boolean;
    }
  | {
      ok: false;
      status: 403;
    };

export type WorkspaceAccess = { workspaceId: string; role: WorkspaceRole; actorId: string };

const isPlatformAdminUser = (session: PasswordSession) =>
  isPlatformAdminAuthConfigured() && isPlatformAdminSession(session);

/** Роль и workspace сессии, null без доступа. При недоступной БД бросает ошибку. */
export async function findWorkspaceAccess(session: PasswordSession): Promise<WorkspaceAccess | null> {
  const email = session.email.toLowerCase();
  const member = await prisma.tenantUser.findFirst({
    where: { email, active: true },
    // Страница и API должны выбрать одно и то же пространство
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, workspaceId: true, role: true },
  });
  if (member) {
    return { workspaceId: member.workspaceId, role: member.role, actorId: member.id };
  }
  if (email === getConfiguredAdminEmail() || isPlatformAdminUser(session)) {
    return { workspaceId: DEFAULT_WORKSPACE_ID, role: "admin", actorId: email };
  }
  return null;
}

/** Каналы, база знаний и настройки AI одни на весь сервер: их меняет только его администратор. */
export function canConfigureConsole(access: Pick<WorkspaceAccess, "workspaceId" | "role">): boolean {
  return access.role === "admin" && access.workspaceId === DEFAULT_WORKSPACE_ID;
}

/** Роль для меню «Отдел продаж»: админу другого клиента не показываем настройки сервера. */
export function menuRole(access: Pick<WorkspaceAccess, "workspaceId" | "role">): WorkspaceRole {
  return access.role === "admin" && !canConfigureConsole(access) ? "manager" : access.role;
}

/**
 * Определяет workspace, роль и флаг Platform Admin для сессии пользователя.
 * При временной недоступности БД откатывается к default/admin (как на существующих страницах).
 */
export async function resolveUserWorkspace(
  session: PasswordSession
): Promise<ResolvedUserWorkspace> {
  let access: WorkspaceAccess | null;
  try {
    access = await findWorkspaceAccess(session);
  } catch {
    // Данные страница берёт через API, а он при недоступной БД отвечает отказом
    access = { workspaceId: DEFAULT_WORKSPACE_ID, role: "admin", actorId: session.email.toLowerCase() };
  }
  if (!access) return { ok: false, status: 403 };
  return { ok: true, ...access, isPlatformAdmin: isPlatformAdminUser(session) };
}

/**
 * Читает эффективный доступ к 3 независимым продуктам и их подмодулям для workspace.
 */
export async function getWorkspaceProductAccess(
  workspaceId: string
): Promise<WorkspaceProductAccess> {
  const defaultAutopostUrl = resolveConfiguredAutopostUrl();
  const [
    crm,
    aiSeller,
    salesAudit,
    reputation,
    audioEnabled,
    voiceSales,
    teamEnabled,
    telegramTracker,
    googleCalendar,
    adsEnabled,
    bridge,
    analyticsEnabled,
    capiSync,
    autopostEnabled,
    autopostConfig,
  ] = await Promise.all([
    isWorkspaceModuleEnabled(workspaceId, "crm_core", { fallback: true }),
    isWorkspaceModuleEnabled(workspaceId, "ai_consultant", { fallback: true }),
    isWorkspaceModuleEnabled(workspaceId, "sales_ai_audit", { fallback: false }),
    isWorkspaceModuleEnabled(workspaceId, "ai_reputation", { fallback: false }),
    isWorkspaceModuleEnabled(workspaceId, "ai_audio_analysis", { fallback: false }),
    isWorkspaceModuleEnabled(workspaceId, "ai_voice_sales", {
      fallback: Boolean((process.env.VOICE_SALES_URL || "").trim()),
    }),
    isWorkspaceModuleEnabled(workspaceId, "team_management", { fallback: true }),
    isWorkspaceModuleEnabled(workspaceId, "telegram_task_tracker", { fallback: false }),
    isWorkspaceModuleEnabled(workspaceId, "google_calendar_sync", { fallback: false }),
    isWorkspaceModuleEnabled(workspaceId, "ads_control", { fallback: true }),
    isWorkspaceModuleEnabled(workspaceId, "cool_traffic_bridge", {
      fallback: getCoolTrafficConfig().enabled,
    }),
    isWorkspaceModuleEnabled(workspaceId, "capi_analytics", { fallback: true }),
    isWorkspaceModuleEnabled(workspaceId, "capi_sync", { fallback: false }),
    isWorkspaceModuleEnabled(workspaceId, "autopost", {
      fallback: Boolean(defaultAutopostUrl),
    }),
    getWorkspaceModuleConfig(workspaceId, "autopost"),
  ]);

  const autopostUrl = sanitizeAutopostUrl(autopostConfig?.url) ?? defaultAutopostUrl;

  return {
    sales: {
      enabled: crm || aiSeller || salesAudit,
      crm,
      aiSeller,
      salesAudit,
      voiceSales,
      analytics: analyticsEnabled,
    },
    reputation: {
      enabled: reputation,
    },
    audio: {
      enabled: audioEnabled,
    },
    team: {
      enabled: teamEnabled,
      telegramTracker,
      googleCalendar,
    },
    ads: {
      enabled: adsEnabled,
      bridge,
    },
    analytics: {
      enabled: analyticsEnabled,
      capiSync,
      bridge,
    },
    autopost: {
      enabled: autopostEnabled && Boolean(autopostUrl),
      url: autopostUrl,
    },
  };
}

/**
 * Возвращает стартовый маршрут внутри продукта «Отдел продаж» согласно купленным подмодулям.
 */
export function getDefaultSalesHref(access: WorkspaceProductAccess): string | null {
  if (access.sales.crm) return "/crm";
  if (access.sales.aiSeller) return "/sales?tab=chats";
  if (access.sales.salesAudit) return "/crm/audit";
  return null;
}

/**
 * Возвращает список доступных продуктов с учётом роли пользователя.
 */
export function getActiveProductEntries(
  access: WorkspaceProductAccess,
  role: WorkspaceRole
): ActiveProductEntry[] {
  const entries: ActiveProductEntry[] = [];

  const salesHref = getDefaultSalesHref(access);
  if (access.sales.enabled && salesHref) {
    entries.push({ key: "sales", href: salesHref });
  }

  // Раздел «Управление командой» (/crm/digests) недоступен для роли viewer
  if (access.team.enabled && role !== "viewer") {
    entries.push({ key: "team", href: "/crm/digests" });
  }

  if (access.ads.enabled) {
    entries.push({ key: "ads", href: "/ads" });
  }

  if (access.analytics.enabled) {
    entries.push({ key: "analytics", href: "/analytics" });
  }

  if (access.reputation.enabled) {
    entries.push({ key: "reputation", href: "/reputation" });
  }

  if (access.audio.enabled) {
    entries.push({ key: "audio", href: "/audio" });
  }

  if (access.autopost.enabled && access.autopost.url) {
    entries.push({ key: "autopost", href: access.autopost.url });
  }

  return entries;
}

/**
 * Если пользователю доступен ровно 1 продукт — возвращает его стартовый URL для авторедиректа.
 */
export function getSingleProductHref(
  access: WorkspaceProductAccess,
  role: WorkspaceRole
): string | null {
  const active = getActiveProductEntries(access, role);
  return active.length === 1 ? active[0].href : null;
}
