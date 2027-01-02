import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_MORNING_POLL_TEXT,
  getTeamRhythmConfig,
  parseRecurringRule,
  resolveTeamSignal,
  runTeamRhythmTick,
  saveTeamRhythmConfig,
  validateAtTime,
} from "@/lib/team-rhythm";

/**
 * Получение настроек командного ритма (утренний опрос, повторяющиеся задачи, сигналы из чата).
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const rhythm = await getTeamRhythmConfig(auth.actor.workspaceId);
  return NextResponse.json({
    ok: true,
    workspaceId: auth.actor.workspaceId,
    rhythm,
  });
}

/**
 * Управление утренним чек-ином, шаблонами повторяющихся задач и сигналами рабочего чата.
 */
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
      { error: "Роль viewer не может менять настройки командного ритма" },
      { status: 403 }
    );
  }

  const workspaceId = auth.actor.workspaceId;
  const action = typeof record.action === "string" ? record.action.trim() : "";

  if (action !== "resolve_signal" && auth.actor.role !== "admin") {
    return NextResponse.json(
      { error: "Менять настройки командного ритма может только admin" },
      { status: 403 }
    );
  }

  if (action === "update_poll") {
    const cfg = await getTeamRhythmConfig(workspaceId);
    const hourRaw = Number(record.morningPollHour);
    cfg.morningPollEnabled = record.morningPollEnabled === true;
    if (Number.isFinite(hourRaw)) {
      cfg.morningPollHour = Math.min(12, Math.max(7, Math.trunc(hourRaw)));
    }
    const text =
      typeof record.morningPollText === "string" ? record.morningPollText.trim() : "";
    cfg.morningPollText = (text || DEFAULT_MORNING_POLL_TEXT).slice(0, 400);
    const saved = await saveTeamRhythmConfig(workspaceId, cfg);
    return NextResponse.json({ ok: true, rhythm: saved });
  }

  if (action === "send_poll_now") {
    const tick = await runTeamRhythmTick({ workspaceId, forcePoll: true });
    const rhythm = await getTeamRhythmConfig(workspaceId);
    return NextResponse.json({ ok: tick.pollSent, tick, rhythm });
  }

  if (action === "add_recurring") {
    const title = typeof record.title === "string" ? record.title.trim().slice(0, 200) : "";
    if (title.length < 2) {
      return NextResponse.json(
        { error: "Название задачи должно быть не короче 2 символов" },
        { status: 400 }
      );
    }
    const rawRule = typeof record.rule === "string" ? record.rule : "";
    const rule = parseRecurringRule(rawRule);
    if (!rule) {
      return NextResponse.json(
        { error: "Некорректное расписание (поддерживаются: daily, mon,wed,fri, month-15, month-last)" },
        { status: 400 }
      );
    }
    const atTime = validateAtTime(record.atTime);
    const assigneeUserId =
      typeof record.assigneeUserId === "string" && record.assigneeUserId.trim()
        ? record.assigneeUserId.trim()
        : null;

    if (assigneeUserId) {
      const user = await prisma.tenantUser.findFirst({
        where: { id: assigneeUserId, workspaceId, active: true },
        select: { id: true },
      });
      if (!user) {
        return NextResponse.json(
          { error: "Указанный исполнитель не найден в команде" },
          { status: 404 }
        );
      }
    }

    const cfg = await getTeamRhythmConfig(workspaceId);
    cfg.recurringTasks.unshift({
      id: crypto.randomUUID(),
      title,
      rule,
      atTime,
      assigneeUserId,
      enabled: true,
      lastSpawnedDate: null,
      createdAt: new Date().toISOString(),
    });
    const saved = await saveTeamRhythmConfig(workspaceId, cfg);
    return NextResponse.json({ ok: true, rhythm: saved }, { status: 201 });
  }

  if (action === "toggle_recurring") {
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id) return NextResponse.json({ error: "Поле id обязательно" }, { status: 400 });
    const cfg = await getTeamRhythmConfig(workspaceId);
    cfg.recurringTasks = cfg.recurringTasks.map((t) =>
      t.id === id ? { ...t, enabled: record.enabled === true } : t
    );
    const saved = await saveTeamRhythmConfig(workspaceId, cfg);
    return NextResponse.json({ ok: true, rhythm: saved });
  }

  if (action === "delete_recurring") {
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id) return NextResponse.json({ error: "Поле id обязательно" }, { status: 400 });
    const cfg = await getTeamRhythmConfig(workspaceId);
    cfg.recurringTasks = cfg.recurringTasks.filter((t) => t.id !== id);
    const saved = await saveTeamRhythmConfig(workspaceId, cfg);
    return NextResponse.json({ ok: true, rhythm: saved });
  }

  if (action === "run_recurring_now") {
    const tick = await runTeamRhythmTick({ workspaceId, forceRecurring: true });
    const rhythm = await getTeamRhythmConfig(workspaceId);
    return NextResponse.json({ ok: true, tick, rhythm });
  }

  if (action === "resolve_signal") {
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id) return NextResponse.json({ error: "Поле id обязательно" }, { status: 400 });
    await resolveTeamSignal(workspaceId, id);
    const rhythm = await getTeamRhythmConfig(workspaceId);
    return NextResponse.json({ ok: true, rhythm });
  }

  return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
}
