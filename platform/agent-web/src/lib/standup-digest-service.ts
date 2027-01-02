import type { CrmActor } from "@/lib/crm-auth";
import { enqueueCrmOutboxEvent } from "@/lib/crm-integrations";
import { prisma } from "@/lib/prisma";
import { getTeamRhythmConfig } from "@/lib/team-rhythm";
import {
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
  normalizeWorkspaceId,
} from "@/lib/workspace-modules";

export type StandupDigestType = "monday" | "friday" | "manual";

export type ManagerDigestMetrics = {
  managerId: string;
  managerName: string;
  dealsCount: number;
  qualifiedCount: number;
  wonCount: number;
  wonAmount: number;
  completedTasks: number;
  overdueTasks: number;
  activeTasks: number;
  targetDeals: number | null;
  targetWon: number | null;
  deviationDeals: number | null;
  deviationWon: number | null;
};

export type StandupDigestPayload = {
  digestType: StandupDigestType;
  periodFrom: string;
  periodTo: string;
  totals: {
    dealsCount: number;
    qualifiedCount: number;
    wonCount: number;
    wonAmount: number;
    completedTasks: number;
    overdueTasks: number;
    activeTasks: number;
  };
  managers: ManagerDigestMetrics[];
  summaryText: string;
};

export function defaultPeriodForDigestType(
  digestType: StandupDigestType,
  now = new Date()
): { periodFrom: Date; periodTo: Date } {
  const days = digestType === "monday" ? 7 : 5;
  const periodTo = now;
  const periodFrom = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { periodFrom, periodTo };
}

export function buildManagerMetrics(params: {
  users: Array<{
    id: string;
    name: string;
    email: string;
    targetDeals?: number | null;
    targetWon?: number | null;
  }>;
  deals: Array<{
    id: string;
    assignedToId: string | null;
    stage: string;
    amount: number;
  }>;
  stageTransitions: Array<{
    dealId: string;
    toStage: string;
  }>;
  tasks: Array<{
    id: string;
    assignedToId: string | null;
    completed: boolean;
    dueAt: Date | null;
    updatedAt: Date;
  }>;
  periodFrom: Date;
  periodTo: Date;
  now: Date;
  targetDeals?: number | null;
  targetWon?: number | null;
}): {
  totals: StandupDigestPayload["totals"];
  managers: ManagerDigestMetrics[];
} {
  const dealOwnerById = new Map<string, string>();
  const managerNames = new Map<string, string>();

  const userTargets = new Map<
    string,
    { targetDeals: number | null; targetWon: number | null }
  >();

  for (const u of params.users) {
    managerNames.set(u.id, u.name || u.email);
    userTargets.set(u.id, {
      targetDeals: typeof u.targetDeals === "number" ? u.targetDeals : null,
      targetWon: typeof u.targetWon === "number" ? u.targetWon : null,
    });
  }
  for (const d of params.deals) {
    const owner = d.assignedToId || "unassigned";
    dealOwnerById.set(d.id, owner);
    if (!managerNames.has(owner)) {
      managerNames.set(owner, owner === "unassigned" ? "Без ответственного" : owner);
    }
  }
  for (const t of params.tasks) {
    const owner = t.assignedToId || "unassigned";
    if (!managerNames.has(owner)) {
      managerNames.set(owner, owner === "unassigned" ? "Без ответственного" : owner);
    }
  }

  const buckets = new Map<string, ManagerDigestMetrics>();
  const ensureBucket = (id: string): ManagerDigestMetrics => {
    let b = buckets.get(id);
    if (!b) {
      const customTarget = userTargets.get(id);
      b = {
        managerId: id,
        managerName: managerNames.get(id) || id,
        dealsCount: 0,
        qualifiedCount: 0,
        wonCount: 0,
        wonAmount: 0,
        completedTasks: 0,
        overdueTasks: 0,
        activeTasks: 0,
        targetDeals:
          customTarget?.targetDeals ?? params.targetDeals ?? null,
        targetWon:
          customTarget?.targetWon ?? params.targetWon ?? null,
        deviationDeals: null,
        deviationWon: null,
      };
      buckets.set(id, b);
    }
    return b;
  };

  for (const u of params.users) {
    ensureBucket(u.id);
  }

  for (const d of params.deals) {
    const b = ensureBucket(d.assignedToId || "unassigned");
    b.dealsCount += 1;
    if (d.stage === "won") {
      b.wonAmount += Number(d.amount || 0);
    }
  }

  for (const tr of params.stageTransitions) {
    const owner = dealOwnerById.get(tr.dealId) || "unassigned";
    const b = ensureBucket(owner);
    if (tr.toStage === "qualified") b.qualifiedCount += 1;
    if (tr.toStage === "won") b.wonCount += 1;
  }

  for (const t of params.tasks) {
    const b = ensureBucket(t.assignedToId || "unassigned");
    if (t.completed) {
      if (t.updatedAt >= params.periodFrom && t.updatedAt <= params.periodTo) {
        b.completedTasks += 1;
      }
    } else if (t.dueAt && t.dueAt < params.now) {
      b.overdueTasks += 1;
    } else {
      b.activeTasks += 1;
    }
  }

  const managers = Array.from(buckets.values()).map((m) => ({
    ...m,
    wonAmount: Math.round(m.wonAmount * 100) / 100,
    deviationDeals:
      m.targetDeals !== null ? m.dealsCount - m.targetDeals : null,
    deviationWon:
      m.targetWon !== null ? m.wonCount - m.targetWon : null,
  }));

  const totals = managers.reduce(
    (acc, m) => ({
      dealsCount: acc.dealsCount + m.dealsCount,
      qualifiedCount: acc.qualifiedCount + m.qualifiedCount,
      wonCount: acc.wonCount + m.wonCount,
      wonAmount: Math.round((acc.wonAmount + m.wonAmount) * 100) / 100,
      completedTasks: acc.completedTasks + m.completedTasks,
      overdueTasks: acc.overdueTasks + m.overdueTasks,
      activeTasks: acc.activeTasks + m.activeTasks,
    }),
    {
      dealsCount: 0,
      qualifiedCount: 0,
      wonCount: 0,
      wonAmount: 0,
      completedTasks: 0,
      overdueTasks: 0,
      activeTasks: 0,
    }
  );

  return { totals, managers };
}

export async function generateStandupDigest(params: {
  workspaceId: string;
  digestType: StandupDigestType;
  periodFrom?: Date;
  periodTo?: Date;
  generatedById?: string | null;
  scheduleStandupSlot?: boolean;
}) {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const now = new Date();
  const defaults = defaultPeriodForDigestType(params.digestType, now);
  const periodFrom = params.periodFrom ?? defaults.periodFrom;
  const periodTo = params.periodTo ?? defaults.periodTo;

  const [users, deals, stageTransitions, tasks, standupCfg] = await Promise.all([
    prisma.tenantUser.findMany({
      where: { workspaceId, active: true },
      select: {
        id: true,
        name: true,
        email: true,
        targetDeals: true,
        targetWon: true,
      },
    }),
    prisma.deal.findMany({
      where: { workspaceId, createdAt: { gte: periodFrom, lte: periodTo } },
      select: { id: true, assignedToId: true, stage: true, amount: true },
    }),
    prisma.dealStageHistory.findMany({
      where: {
        workspaceId,
        createdAt: { gte: periodFrom, lte: periodTo },
        toStage: { in: ["qualified", "won"] },
      },
      select: { dealId: true, toStage: true },
    }),
    prisma.crmTask.findMany({
      where: { workspaceId },
      select: {
        id: true,
        assignedToId: true,
        completed: true,
        dueAt: true,
        updatedAt: true,
      },
    }),
    getWorkspaceModuleConfig(workspaceId, "standup_digests"),
  ]);

  const targetDeals =
    typeof standupCfg?.targetDeals === "number" ? standupCfg.targetDeals : null;
  const targetWon =
    typeof standupCfg?.targetWon === "number" ? standupCfg.targetWon : null;

  const { totals, managers } = buildManagerMetrics({
    users,
    deals,
    stageTransitions,
    tasks,
    periodFrom,
    periodTo,
    now,
    targetDeals,
    targetWon,
  });

  const label =
    params.digestType === "monday"
      ? "Планёрка (Пн)"
      : params.digestType === "friday"
        ? "Итоги недели (Пт)"
        : "Сводка отдела продаж";

  let summaryText =
    `${label}: сделок ${totals.dealsCount}, квалифицировано ${totals.qualifiedCount}, ` +
    `успешно ${totals.wonCount} (${totals.wonAmount}), задач закрыто ${totals.completedTasks}, ` +
    `просрочено ${totals.overdueTasks}.`;

  // Факты и цитаты из рабочего Telegram-чата строго из БД (без выдумок LLM)
  try {
    const rhythm = await getTeamRhythmConfig(workspaceId);
    const periodSignals = rhythm.recentSignals
      .filter((s) => {
        const ts = new Date(s.createdAt).getTime();
        return Number.isFinite(ts) && ts >= periodFrom.getTime() && ts <= periodTo.getTime();
      })
      .slice(0, 6);
    if (periodSignals.length > 0) {
      const kindMap: Record<string, string> = {
        problem: "Проблема",
        move_due: "Перенос",
        done: "Выполнено",
        progress: "Прогресс",
        question: "Вопрос",
      };
      const lines = periodSignals.map(
        (s) =>
          `• [${kindMap[s.kind] ?? s.kind}] ${s.authorName}: «${s.quote.slice(0, 140)}»`
      );
      summaryText += `\n\nФакты из рабочего чата (цитаты из БД):\n${lines.join("\n")}`;
    }
  } catch {
    // Если модуль ритма ещё не инициализирован — формируем сводку без секции цитат.
  }

  const payloadJson: StandupDigestPayload = {
    digestType: params.digestType,
    periodFrom: periodFrom.toISOString(),
    periodTo: periodTo.toISOString(),
    totals,
    managers,
    summaryText,
  };

  const digest = await prisma.standupDigest.create({
    data: {
      workspaceId,
      digestType: params.digestType,
      periodFrom,
      periodTo,
      generatedById: params.generatedById ?? null,
      payloadJson: payloadJson as never,
    },
  });

  if (params.scheduleStandupSlot !== false) {
    const calEnabled = await isWorkspaceModuleEnabled(
      workspaceId,
      "google_calendar_sync",
      { fallback: false }
    );
    if (calEnabled) {
      const calCfg = await getWorkspaceModuleConfig(workspaceId, "google_calendar_sync");
      if (calCfg?.syncStandupSlots !== false) {
        const slotStart = new Date(now.getTime() + 60 * 60 * 1000);
        const slotEnd = new Date(slotStart.getTime() + 30 * 60 * 1000);
        await enqueueCrmOutboxEvent({
          workspaceId,
          target: "google_calendar",
          eventType: "standup_slot_sync",
          idempotencyKey: `standup-slot:${workspaceId}:${params.digestType}:${periodTo.toISOString().slice(0, 10)}`,
          payload: {
            digestId: digest.id,
            summary: `${label} · ${workspaceId}`,
            description: `${summaryText}\nСводка: /crm/digests?id=${digest.id}`,
            startIso: slotStart.toISOString(),
            endIso: slotEnd.toISOString(),
          },
        });
      }
    }
  }

  return digest;
}

export async function listStandupDigestsForActor(actor: CrmActor) {
  if (actor.role === "viewer") {
    return {
      ok: false as const,
      status: 403,
      error: "Роль viewer не имеет доступа к сводкам планёрок",
    };
  }

  const rows = await prisma.standupDigest.findMany({
    where: { workspaceId: actor.workspaceId },
    orderBy: { createdAt: "desc" },
    take: 20,
  });

  if (actor.role === "manager") {
    // Менеджер видит только свой блок метрик и свои агрегаты без цифр коллег
    const filtered = rows.map((r) => {
      const p = r.payloadJson as StandupDigestPayload;
      const myManagers = Array.isArray(p?.managers)
        ? p.managers.filter((m) => m.managerId === actor.userId)
        : [];
      const mine = myManagers[0];
      const myTotals = mine
        ? {
            dealsCount: mine.dealsCount,
            qualifiedCount: mine.qualifiedCount,
            wonCount: mine.wonCount,
            wonAmount: mine.wonAmount,
            completedTasks: mine.completedTasks,
            overdueTasks: mine.overdueTasks,
            activeTasks: mine.activeTasks,
          }
        : {
            dealsCount: 0,
            qualifiedCount: 0,
            wonCount: 0,
            wonAmount: 0,
            completedTasks: 0,
            overdueTasks: 0,
            activeTasks: 0,
          };
      return {
        ...r,
        payloadJson: {
          ...p,
          totals: myTotals,
          managers: myManagers,
          summaryText: `Личная сводка: сделок ${myTotals.dealsCount}, qualified ${myTotals.qualifiedCount}, won ${myTotals.wonCount}, просрочено задач ${myTotals.overdueTasks}.`,
        },
      };
    });
    return { ok: true as const, digests: filtered };
  }

  return { ok: true as const, digests: rows };
}
