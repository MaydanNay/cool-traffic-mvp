import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { analyticsEnabled } from "@/lib/analytics-settings";

export async function POST(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!analyticsEnabled()) return NextResponse.json({ error: "Аналитика выключена" }, { status: 404 });
  const body = (await request.json().catch(() => ({}))) as { chatId?: string };
  const chatId = String(body.chatId || "").trim();
  if (!chatId) return NextResponse.json({ error: "Укажите chat id" }, { status: 400 });
  const url = (process.env.ANALYTICS_URL || "http://analytics:3005").replace(/\/$/, "");
  const key = process.env.ANALYTICS_API_KEY || "";
  try {
    const res = await fetch(`${url}/internal/test-report`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Analytics-Key": key },
      body: JSON.stringify({ chatId }),
      signal: AbortSignal.timeout(30_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json({ error: "Сервис аналитики недоступен" }, { status: 502 });
    }
    return NextResponse.json(data);
  } catch (error) {
    console.error("[agent-web/analytics/test-report]", error);
    return NextResponse.json({ error: "Сервис аналитики недоступен" }, { status: 502 });
  }
}
