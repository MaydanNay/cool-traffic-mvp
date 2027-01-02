import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { flushCalendarOutbox } from "@/lib/crm-integrations";
import { deleteCrmTaskForActor, updateCrmTaskForActor } from "@/lib/crm-service";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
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

  const { id } = await context.params;
  const res = await updateCrmTaskForActor(auth.actor, id, {
    title: typeof record.title === "string" ? record.title : undefined,
    completed: typeof record.completed === "boolean" ? record.completed : undefined,
    dueAt:
      typeof record.dueAt === "string"
        ? record.dueAt
        : record.dueAt === null
          ? null
          : undefined,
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

  await flushCalendarOutbox();
  return NextResponse.json({ ok: true, task: res.task });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  const res = await deleteCrmTaskForActor(auth.actor, id);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  await flushCalendarOutbox();
  return NextResponse.json({ ok: true });
}
