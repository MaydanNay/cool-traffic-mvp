import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { analyticsEnabled } from "@/lib/analytics-settings";
import { prisma } from "@/lib/prisma";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Ctx) {
  const auth = await authorizeConsole(request, "write");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!analyticsEnabled()) return NextResponse.json({ error: "Аналитика выключена" }, { status: 404 });
  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { date?: string };
  const date = String(body.date || "");
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "Нужна дата YYYY-MM-DD" }, { status: 400 });
  }
  const conversation = await prisma.agentConversation.findFirst({
    where: { id, workspaceId: auth.actor.workspaceId },
    select: { id: true },
  });
  if (!conversation) return NextResponse.json({ error: "Диалог не найден" }, { status: 404 });
  const url = (process.env.ANALYTICS_URL || "http://analytics:3005").replace(/\/$/, "");
  const key = process.env.ANALYTICS_API_KEY || "";
  try {
    const res = await fetch(`${url}/internal/eval`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Analytics-Key": key },
      body: JSON.stringify({ conversationId: id, date }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return NextResponse.json({ error: "Не удалось поставить переоценку" }, { status: 502 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[agent-web/conversations/reeval]", error);
    return NextResponse.json({ error: "Сервис аналитики недоступен" }, { status: 502 });
  }
}
