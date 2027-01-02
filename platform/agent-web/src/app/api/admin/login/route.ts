import { NextResponse } from "next/server";
import {
  adminSessionCookieOptions,
  createPasswordSessionToken,
  AGENT_ADMIN_COOKIE,
  isPasswordAuthConfigured,
  verifyAdminPassword,
} from "@/lib/password-auth";
import {
  checkLoginRateLimit,
  clearLoginFailures,
  loginClientKey,
  reserveLoginAttempt,
} from "@/lib/login-rate-limit";

export async function POST(request: Request) {
  try {
    if (!isPasswordAuthConfigured()) {
      return NextResponse.json({ error: "Вход по паролю не настроен" }, { status: 503 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }

    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const email = typeof record.email === "string" ? record.email : "";
    const password = typeof record.password === "string" ? record.password : "";

    if (!email || !password) {
      return NextResponse.json({ error: "Укажите email и пароль" }, { status: 400 });
    }

    const clientKey = loginClientKey(request);
    const limit = checkLoginRateLimit(clientKey);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Слишком много попыток входа. Попробуйте позже." },
        {
          status: 429,
          headers: { "Retry-After": String(limit.retryAfterSec) },
        }
      );
    }

    reserveLoginAttempt(clientKey);
    if (!verifyAdminPassword(email, password)) {
      return NextResponse.json({ error: "Неверный email или пароль" }, { status: 401 });
    }
    clearLoginFailures(clientKey);

    const token = createPasswordSessionToken(email);
    if (!token) {
      return NextResponse.json(
        { error: "Не настроен секрет сессии (JWT_SECRET)" },
        { status: 503 }
      );
    }

    const response = NextResponse.json({ ok: true });
    response.cookies.set(AGENT_ADMIN_COOKIE, token, adminSessionCookieOptions());
    return response;
  } catch (error) {
    console.error("[agent-web/api/admin/login]", error);
    return NextResponse.json({ error: "Не удалось войти" }, { status: 500 });
  }
}
