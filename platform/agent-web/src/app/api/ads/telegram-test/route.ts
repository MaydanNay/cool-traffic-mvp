import { NextResponse } from "next/server";
import { adsServiceError } from "@/lib/ads-settings";
import { authorizeConsole } from "@/lib/console-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";

/** Тестовое сообщение в указанный чат: проверка бота и chat_id до сохранения. */
export async function POST(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const body = (await request.json().catch(() => null)) as { chat_id?: unknown } | null;
  const chatId = typeof body?.chat_id === "string" ? body.chat_id.trim().slice(0, 100) : "";
  if (!chatId) return NextResponse.json({ error: "Укажите ID чата" }, { status: 400 });

  const res = await callCoolTrafficApi("/telegram/test", { method: "POST", body: { chat_id: chatId } });
  if (!res.ok) {
    return NextResponse.json(
      { error: adsServiceError(res.status, res.error) },
      { status: res.status === 401 ? 502 : res.status }
    );
  }
  return NextResponse.json({ ok: true });
}
