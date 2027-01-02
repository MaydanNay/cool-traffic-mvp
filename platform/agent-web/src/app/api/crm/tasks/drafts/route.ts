import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { flushCalendarOutbox } from "@/lib/crm-integrations";
import { prisma } from "@/lib/prisma";
import { cancelTaskDraft, confirmTaskDraft } from "@/lib/telegram-task-tracker";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const statusParam = url.searchParams.get("status")?.trim();
  const where: Record<string, unknown> = {
    workspaceId: auth.actor.workspaceId,
  };
  if (
    statusParam === "pending" ||
    statusParam === "confirmed" ||
    statusParam === "cancelled" ||
    statusParam === "expired"
  ) {
    where.status = statusParam;
  }

  const drafts = await prisma.taskDraft.findMany({
    where: where as never,
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json({ ok: true, drafts });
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
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Роль viewer не может управлять черновиками задач" },
      { status: 403 }
    );
  }

  const draftId = typeof record.draftId === "string" ? record.draftId.trim() : "";
  const action = typeof record.action === "string" ? record.action.trim() : "";
  if (!draftId) {
    return NextResponse.json({ error: "Поле draftId обязательно" }, { status: 400 });
  }

  if (action === "confirm") {
    const assigneeUserIdOverride =
      typeof record.assigneeUserId === "string"
        ? record.assigneeUserId.trim() || null
        : record.assigneeUserId === null
          ? null
          : undefined;
    const res = await confirmTaskDraft({
      draftId,
      workspaceId: auth.actor.workspaceId,
      assigneeUserIdOverride,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message, code: res.code }, { status: res.status });
    }
    if (!res.alreadyProcessed) {
      await flushCalendarOutbox();
    }
    return NextResponse.json({
      ok: true,
      idempotent: res.alreadyProcessed,
      taskId: res.taskId ?? res.task?.id ?? null,
      task: res.task ?? null,
      message: res.message,
    });
  }

  if (action === "cancel") {
    const res = await cancelTaskDraft({
      draftId,
      workspaceId: auth.actor.workspaceId,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.message }, { status: res.status });
    }
    return NextResponse.json({
      ok: true,
      idempotent: res.alreadyProcessed,
      message: res.message,
      status: res.status ?? "cancelled",
    });
  }

  return NextResponse.json(
    { error: "Поле action должно быть confirm или cancel" },
    { status: 400 }
  );
}
