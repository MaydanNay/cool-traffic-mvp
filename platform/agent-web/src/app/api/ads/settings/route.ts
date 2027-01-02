import { NextResponse } from "next/server";
import { adsServiceError, type AdsSettings, type TelegramInfo } from "@/lib/ads-settings";
import { authorizeConsole } from "@/lib/console-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";

const failed = (res: { status: number; error: string }) =>
  // 401 сервиса рекламы не значит, что человек вышел из кабинета
  NextResponse.json(
    { error: adsServiceError(res.status, res.error) },
    { status: res.status === 401 ? 502 : res.status }
  );

/** Расписание и чат общие на весь сервис рекламы, поэтому только администратору сервера. */
export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const [settings, telegram] = await Promise.all([
    callCoolTrafficApi<AdsSettings>("/settings"),
    callCoolTrafficApi<TelegramInfo>("/telegram/info"),
  ]);
  if (!settings.ok) return failed(settings);
  return NextResponse.json({ settings: settings.data, telegram: telegram.ok ? telegram.data : null });
}

export async function POST(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const text = (key: string) =>
    typeof body?.[key] === "string" ? (body[key] as string).trim().slice(0, 100) : "";
  const interval = Number(body?.alerts_interval_minutes);
  if (!text("timezone") || !text("rnp_cron") || !text("report_cron")) {
    return NextResponse.json({ error: "Заполните часовой пояс и время задач" }, { status: 400 });
  }
  if (!Number.isInteger(interval) || interval < 1 || interval > 1440) {
    return NextResponse.json({ error: "Интервал алертов: от 1 до 1440 минут" }, { status: 400 });
  }

  const res = await callCoolTrafficApi("/settings", {
    method: "POST",
    body: {
      timezone: text("timezone"),
      rnp_cron: text("rnp_cron"),
      report_cron: text("report_cron"),
      alerts_interval_minutes: interval,
      telegram_default_chat_id: text("telegram_default_chat_id") || null,
    },
  });
  if (!res.ok) return failed(res);
  return NextResponse.json({ settings: res.data });
}
