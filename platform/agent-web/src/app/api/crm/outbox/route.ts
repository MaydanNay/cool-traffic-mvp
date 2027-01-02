import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { requeueOutboxEventForWorkspace } from "@/lib/crm-integrations";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Просмотр очереди интеграций доступен только admin" },
      { status: 403 }
    );
  }

  const workspaceId = auth.actor.workspaceId;
  const [events, grouped] = await Promise.all([
    prisma.crmOutbox.findMany({
      where: { workspaceId },
      select: {
        id: true,
        target: true,
        eventType: true,
        status: true,
        attempts: true,
        nextRetryAt: true,
        lastError: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
    prisma.crmOutbox.groupBy({
      by: ["status"],
      where: { workspaceId },
      _count: { _all: true },
    }),
  ]);

  const counts = { pending: 0, processing: 0, sent: 0, failed: 0, skipped: 0 };
  for (const row of grouped) {
    const key = row.status as keyof typeof counts;
    if (key in counts) counts[key] = row._count._all;
  }

  return NextResponse.json({ workspaceId, counts, events });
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
      { error: "Ручной ретрай очереди доступен только admin" },
      { status: 403 }
    );
  }

  const outboxId = typeof record.id === "string" ? record.id.trim() : "";
  if (!outboxId) {
    return NextResponse.json({ error: "Поле id обязательно" }, { status: 400 });
  }

  const res = await requeueOutboxEventForWorkspace(auth.actor.workspaceId, outboxId);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json({ ok: true });
}
