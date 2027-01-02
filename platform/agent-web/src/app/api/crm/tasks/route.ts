import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { flushCalendarOutbox } from "@/lib/crm-integrations";
import { createCrmTaskForActor, listCrmTasksForActor } from "@/lib/crm-service";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const tasks = await listCrmTasksForActor(auth.actor, {
    status: url.searchParams.get("status"),
    assignedToId: url.searchParams.get("assignedToId"),
    dealId: url.searchParams.get("dealId"),
  });

  return NextResponse.json({ ok: true, tasks });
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

  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (!title) {
    return NextResponse.json({ error: "Поле title обязательно" }, { status: 400 });
  }

  const res = await createCrmTaskForActor(auth.actor, {
    title,
    dealId: typeof record.dealId === "string" ? record.dealId : undefined,
    leadId: typeof record.leadId === "string" ? record.leadId : undefined,
    dueAt: typeof record.dueAt === "string" ? record.dueAt : undefined,
    assignedToId:
      typeof record.assignedToId === "string"
        ? record.assignedToId
        : record.assignedToId === null
          ? null
          : undefined,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  // Сразу отправляем событие задачи в Google Календарь через Outbox (best-effort)
  await flushCalendarOutbox();

  return NextResponse.json({ ok: true, task: res.task }, { status: 201 });
}
