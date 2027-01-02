import type { TenantRole } from "@prisma/client";
import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { prisma } from "@/lib/prisma";
import { getTelegramTrackerConfig } from "@/lib/telegram-task-tracker";

const ROLES = new Set<TenantRole>(["admin", "manager", "viewer"]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const [users, trackerCfg] = await Promise.all([
    prisma.tenantUser.findMany({
      where: { workspaceId: auth.actor.workspaceId, active: true },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        telegramUsername: true,
        telegramUserId: true,
        targetDeals: true,
        targetWon: true,
      },
      orderBy: { name: "asc" },
    }),
    getTelegramTrackerConfig(auth.actor.workspaceId),
  ]);

  return NextResponse.json({
    ok: true,
    workspaceId: auth.actor.workspaceId,
    users,
    trackerConfig: {
      enabled: trackerCfg.enabled,
      chatId: trackerCfg.chatId,
      managerChatId: trackerCfg.managerChatId,
      reminderCooldownHours: trackerCfg.reminderCooldownHours,
      draftTtlHours: trackerCfg.draftTtlHours,
      hasBotToken: Boolean(trackerCfg.botToken),
      hasWebhookSecret: Boolean(process.env.TELEGRAM_TASKS_WEBHOOK_SECRET?.trim()),
      webhookPath: "/api/webhooks/telegram/tasks",
    },
  });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const auth = await authorizeCrmFromRequest(
    request,
    typeof record.workspaceId === "string" ? record.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Управлять командой тенанта может только admin" },
      { status: 403 }
    );
  }

  const email = typeof record.email === "string" ? record.email.trim().toLowerCase() : "";
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const role = typeof record.role === "string" ? (record.role.trim() as TenantRole) : "manager";

  if (!email || !name || !ROLES.has(role)) {
    return NextResponse.json(
      { error: "Поля email, name и role (admin|manager|viewer) обязательны" },
      { status: 400 }
    );
  }

  const user = await prisma.tenantUser.upsert({
    where: {
      workspaceId_email: { workspaceId: auth.actor.workspaceId, email },
    },
    create: {
      workspaceId: auth.actor.workspaceId,
      email,
      name: name.slice(0, 120),
      role,
      active: true,
    },
    update: {
      name: name.slice(0, 120),
      role,
      active: record.active === false ? false : true,
    },
  });

  return NextResponse.json({ ok: true, user });
}

function normalizeOptionalTelegramUsername(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  return cleaned ? cleaned.slice(0, 64) : null;
}

function normalizeOptionalNonNegativeInt(raw: unknown): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.floor(n);
}

export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const auth = await authorizeCrmFromRequest(
    request,
    typeof record.workspaceId === "string" ? record.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Изменять настройки участников может только admin" },
      { status: 403 }
    );
  }

  const userId = typeof record.id === "string" ? record.id.trim() : "";
  if (!userId) {
    return NextResponse.json({ error: "Поле id обязательно" }, { status: 400 });
  }

  const existing = await prisma.tenantUser.findUnique({ where: { id: userId } });
  if (!existing || existing.workspaceId !== auth.actor.workspaceId) {
    return NextResponse.json({ error: "Участник не найден" }, { status: 404 });
  }

  const telegramUsername = normalizeOptionalTelegramUsername(record.telegramUsername);
  const telegramUserId =
    record.telegramUserId === undefined
      ? undefined
      : record.telegramUserId === null || record.telegramUserId === ""
        ? null
        : typeof record.telegramUserId === "string"
          ? record.telegramUserId.trim().slice(0, 64)
          : undefined;
  const targetDeals = normalizeOptionalNonNegativeInt(record.targetDeals);
  const targetWon = normalizeOptionalNonNegativeInt(record.targetWon);

  const user = await prisma.tenantUser.update({
    where: { id: userId },
    data: {
      ...(telegramUsername !== undefined ? { telegramUsername } : {}),
      ...(telegramUserId !== undefined ? { telegramUserId } : {}),
      ...(targetDeals !== undefined ? { targetDeals } : {}),
      ...(targetWon !== undefined ? { targetWon } : {}),
    },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      telegramUsername: true,
      telegramUserId: true,
      targetDeals: true,
      targetWon: true,
    },
  });

  return NextResponse.json({ ok: true, user });
}
