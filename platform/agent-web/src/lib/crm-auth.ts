import crypto from "node:crypto";
import { isAdminTelegramUser } from "@/lib/admin-access";
import { getInitDataFromRequest, isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import {
  AGENT_ADMIN_COOKIE,
  getConfiguredAdminEmail,
  getCookieValue,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import { prisma } from "@/lib/prisma";
import { parseTelegramUser, validateTelegramInitData } from "@/lib/telegram";
import { DEFAULT_WORKSPACE_ID, normalizeWorkspaceId } from "@/lib/workspace-modules";

export type CrmTenantRole = "admin" | "manager" | "viewer";

export type CrmActor = {
  workspaceId: string;
  userId: string;
  email: string;
  role: CrmTenantRole;
};

export type CrmAuthResult =
  | { ok: true; actor: CrmActor }
  | { ok: false; status: number; error: string };

function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function getServiceToken(): string {
  return (
    process.env.CRM_SERVICE_TOKEN?.trim() ||
    process.env.AGENT_API_KEY?.trim() ||
    ""
  );
}

function parseRole(raw: string | null | undefined): CrmTenantRole {
  if (raw === "admin" || raw === "manager" || raw === "viewer") return raw;
  return "manager";
}

/**
 * Авторизация и изоляция тенанта для CRM API.
 * Проверяет принадлежность к workspaceId и роль (admin / manager / viewer).
 */
export async function authorizeCrmFromRequest(
  request: Request,
  requestedWorkspaceIdRaw?: string | null
): Promise<CrmAuthResult> {
  let requestedWorkspaceId: string | null = null;
  if (requestedWorkspaceIdRaw && requestedWorkspaceIdRaw.trim()) {
    try {
      requestedWorkspaceId = normalizeWorkspaceId(requestedWorkspaceIdRaw);
    } catch {
      return { ok: false, status: 400, error: "Некорректный workspaceId" };
    }
  }

  // 1. Межсервисная/контекстная авторизация (Bearer token + X-Crm-Workspace-Id)
  const serviceToken = getServiceToken();
  const authHeader = request.headers.get("authorization") || "";
  if (serviceToken && authHeader.startsWith("Bearer ")) {
    const provided = authHeader.slice("Bearer ".length).trim();
    if (!timingSafeEqualString(provided, serviceToken)) {
      return { ok: false, status: 403, error: "Неверный токен доступа CRM" };
    }
    const headerWs = request.headers.get("x-crm-workspace-id");
    let actorWs = DEFAULT_WORKSPACE_ID;
    try {
      actorWs = normalizeWorkspaceId(headerWs);
    } catch {
      return { ok: false, status: 400, error: "Некорректный X-Crm-Workspace-Id" };
    }
    if (requestedWorkspaceId && requestedWorkspaceId !== actorWs) {
      return { ok: false, status: 403, error: "Доступ к чужому workspace запрещён" };
    }
    const email = (request.headers.get("x-crm-user-email") || "service@local").trim().toLowerCase();
    const userId = (request.headers.get("x-crm-user-id") || email).trim();
    const role = parseRole(request.headers.get("x-crm-role"));
    return {
      ok: true,
      actor: { workspaceId: actorWs, userId, email, role },
    };
  }

  if (!isAnyAdminAuthConfigured()) {
    return { ok: false, status: 503, error: "Вход не настроен" };
  }

  // 2. Сессия браузера (cookie) или Telegram initData
  let sessionEmail: string | null = null;
  const cookieToken = getCookieValue(request.headers.get("cookie"), AGENT_ADMIN_COOKIE);
  const session = verifyPasswordSessionToken(cookieToken);
  if (session) {
    sessionEmail = session.email.toLowerCase();
  } else {
    const initData = getInitDataFromRequest(request);
    const botToken = process.env.ADMIN_BOT_TOKEN?.trim() || "";
    if (initData && botToken && validateTelegramInitData(initData, botToken)) {
      const user = parseTelegramUser(initData);
      if (isAdminTelegramUser(user)) {
        sessionEmail = `tg:${user?.id}`;
      }
    }
  }

  if (!sessionEmail) {
    return { ok: false, status: 403, error: "Требуется вход в CRM" };
  }

  // Ищем пользователя в TenantUser; для владельца инстанса (AGENT_ADMIN_EMAIL) fallback в default admin
  const targetWs = requestedWorkspaceId || DEFAULT_WORKSPACE_ID;
  try {
    const tenantUser = await prisma.tenantUser.findUnique({
      where: {
        workspaceId_email: { workspaceId: targetWs, email: sessionEmail },
      },
      select: { id: true, workspaceId: true, email: true, role: true, active: true },
    });

    if (tenantUser) {
      if (!tenantUser.active) {
        return { ok: false, status: 403, error: "Пользователь деактивирован в workspace" };
      }
      return {
        ok: true,
        actor: {
          workspaceId: tenantUser.workspaceId,
          userId: tenantUser.id,
          email: tenantUser.email,
          role: tenantUser.role as CrmTenantRole,
        },
      };
    }

    // Проверяем, не привязан ли пользователь к другому workspace
    const anyMembership = await prisma.tenantUser.findFirst({
      where: { email: sessionEmail, active: true },
      select: { id: true, workspaceId: true, email: true, role: true },
    });
    if (anyMembership) {
      if (requestedWorkspaceId && requestedWorkspaceId !== anyMembership.workspaceId) {
        return { ok: false, status: 403, error: "Доступ к чужому workspace запрещён" };
      }
      return {
        ok: true,
        actor: {
          workspaceId: anyMembership.workspaceId,
          userId: anyMembership.id,
          email: anyMembership.email,
          role: anyMembership.role as CrmTenantRole,
        },
      };
    }
  } catch (error) {
    console.error("[crm-auth] ошибка проверки TenantUser", error);
  }

  const configuredAdmin = getConfiguredAdminEmail();
  if (configuredAdmin && sessionEmail === configuredAdmin) {
    if (requestedWorkspaceId && requestedWorkspaceId !== DEFAULT_WORKSPACE_ID) {
      return { ok: false, status: 403, error: "Доступ к чужому workspace запрещён" };
    }
    return {
      ok: true,
      actor: {
        workspaceId: DEFAULT_WORKSPACE_ID,
        userId: sessionEmail,
        email: sessionEmail,
        role: "admin",
      },
    };
  }

  return { ok: false, status: 403, error: "Нет доступа к выбранному workspace" };
}
