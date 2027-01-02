import { NextResponse } from "next/server";
import { isAdminAllowlistConfigured, isAdminTelegramUser } from "@/lib/admin-access";
import {
  AGENT_ADMIN_COOKIE,
  adminSessionCookieOptions,
  createTelegramSessionToken,
  sessionSecretConfigured,
} from "@/lib/password-auth";
import { parseTelegramUser, validateTelegramInitData } from "@/lib/telegram";

export async function POST(request: Request) {
  try {
    const botToken = process.env.ADMIN_BOT_TOKEN?.trim() || "";
    if (!botToken || !sessionSecretConfigured()) {
      return NextResponse.json(
        { error: "Вход через Telegram не настроен (ADMIN_BOT_TOKEN + session secret)" },
        { status: 503 }
      );
    }
    if (process.env.NODE_ENV === "production" && !isAdminAllowlistConfigured()) {
      return NextResponse.json(
        { error: "Задайте CRM_ADMIN_TELEGRAM_IDS или CRM_ADMIN_TELEGRAM_USERNAMES" },
        { status: 503 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }

    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const initData =
      typeof record.initData === "string"
        ? record.initData
        : request.headers.get("x-telegram-init-data") || "";

    if (!initData || !validateTelegramInitData(initData, botToken)) {
      return NextResponse.json({ error: "Недействительная сессия Telegram" }, { status: 403 });
    }

    const user = parseTelegramUser(initData);
    if (!isAdminTelegramUser(user)) {
      return NextResponse.json({ error: "Доступ запрещён" }, { status: 403 });
    }

    const token = createTelegramSessionToken();
    if (!token) {
      return NextResponse.json({ error: "Не настроен секрет сессии" }, { status: 503 });
    }

    const response = NextResponse.json({
      ok: true,
      user: user
        ? { id: user.id, username: user.username, first_name: user.first_name }
        : null,
    });
    response.cookies.set(AGENT_ADMIN_COOKIE, token, adminSessionCookieOptions());
    return response;
  } catch (error) {
    console.error("[agent-web/api/admin/telegram-login]", error);
    return NextResponse.json({ error: "Не удалось войти через Telegram" }, { status: 500 });
  }
}
