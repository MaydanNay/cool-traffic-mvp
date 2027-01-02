import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as GET_TASKS, POST as POST_TASK } from "@/app/api/crm/tasks/route";
import { PATCH as PATCH_TASK } from "@/app/api/crm/tasks/[id]/route";
import {
  GET as GET_DRAFTS,
  POST as POST_DRAFTS,
} from "@/app/api/crm/tasks/drafts/route";
import { GET as GET_TEAM, PATCH as PATCH_TEAM } from "@/app/api/crm/team/route";
import { POST as POST_REMINDERS } from "@/app/api/internal/crm/tasks/reminders/route";
import { POST as POST_SCHEDULED_DIGESTS } from "@/app/api/internal/crm/digests/scheduled/route";
import { POST as POST_TELEGRAM_WEBHOOK } from "@/app/api/webhooks/telegram/tasks/route";
import { prisma } from "./prisma";
import {
  confirmTaskDraft,
  deliverStandupDigestToTelegram,
  handleTelegramTaskCallback,
  parseTaskMessageWithLlm,
  runTaskRemindersAndEscalations,
} from "./telegram-task-tracker";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("Управление командой и Telegram-бот-трекер задач", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of [
      "CRM_SERVICE_TOKEN",
      "CRM_OUTBOX_CRON_KEY",
      "INTERNAL_API_KEY",
      "TELEGRAM_TASKS_WEBHOOK_SECRET",
      "TELEGRAM_TRACKER_BOT_TOKEN",
      "OPENAI_API_KEY",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
    process.env.CRM_OUTBOX_CRON_KEY = "cron-secret-key";
    process.env.TELEGRAM_TASKS_WEBHOOK_SECRET = "tg-webhook-secret";
    process.env.TELEGRAM_TRACKER_BOT_TOKEN = "123456:SUPER_SECRET_BOT_TOKEN";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("изоляция workspaceId и RBAC на задачах, черновиках и команде (без утечки секретов)", async () => {
    // 1. Cross-tenant доступ запрещён
    const rCrossTasks = await GET_TASKS(
      new Request("http://localhost/api/crm/tasks?workspaceId=tenant_b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rCrossTasks.status).toBe(403);

    // 2. viewer не может создавать/менять задачи и подтверждать черновики
    const rViewerTask = await POST_TASK(
      new Request("http://localhost/api/crm/tasks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
        body: JSON.stringify({ title: "Позвонить" }),
      })
    );
    expect(rViewerTask.status).toBe(403);

    const rViewerDraft = await POST_DRAFTS(
      new Request("http://localhost/api/crm/tasks/drafts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
        body: JSON.stringify({ draftId: "d1", action: "confirm" }),
      })
    );
    expect(rViewerDraft.status).toBe(403);

    // 3. manager не может менять чужую задачу (403) или задачу другого тенанта (404)
    vi.spyOn(prisma.crmTask, "findUnique").mockResolvedValueOnce({
      id: "task-other-mgr",
      workspaceId: "tenant_a",
      assignedToId: "mgr-2",
      title: "Чужая задача",
      completed: false,
      dueAt: null,
    } as never);
    const rMgrPatchOther = await PATCH_TASK(
      new Request("http://localhost/api/crm/tasks/task-other-mgr", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "manager",
          "X-Crm-User-Id": "mgr-1",
        },
        body: JSON.stringify({ completed: true }),
      }),
      { params: Promise.resolve({ id: "task-other-mgr" }) }
    );
    expect(rMgrPatchOther.status).toBe(403);

    vi.spyOn(prisma.crmTask, "findUnique").mockResolvedValueOnce({
      id: "task-foreign",
      workspaceId: "tenant_b",
      assignedToId: "mgr-1",
      title: "Чужой тенант",
      completed: false,
      dueAt: null,
    } as never);
    const rForeignTask = await PATCH_TASK(
      new Request("http://localhost/api/crm/tasks/task-foreign", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({ completed: true }),
      }),
      { params: Promise.resolve({ id: "task-foreign" }) }
    );
    expect(rForeignTask.status).toBe(404);

    // 4. manager не может менять настройки участников команды (PATCH /api/crm/team -> 403)
    const rMgrTeamPatch = await PATCH_TEAM(
      new Request("http://localhost/api/crm/team", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "manager",
        },
        body: JSON.stringify({ id: "u1", telegramUsername: "@ivan" }),
      })
    );
    expect(rMgrTeamPatch.status).toBe(403);

    // 5. GET /api/crm/team не утекает секреты botToken и TELEGRAM_TASKS_WEBHOOK_SECRET
    vi.spyOn(prisma.tenantUser, "findMany").mockResolvedValue([
      {
        id: "u1",
        email: "ivan@test.kz",
        name: "Иван",
        role: "manager",
        telegramUsername: "ivan_sales",
        telegramUserId: "999",
        targetDeals: 10,
        targetWon: 3,
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      workspaceId: "tenant_a",
      moduleKey: "telegram_task_tracker",
      enabled: true,
      config: { chatId: "-100123", managerChatId: "-100999" },
    } as never);

    const rTeamGet = await GET_TEAM(
      new Request("http://localhost/api/crm/team?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rTeamGet.status).toBe(200);
    const bodyText = await rTeamGet.text();
    expect(bodyText).not.toContain("SUPER_SECRET_BOT_TOKEN");
    expect(bodyText).not.toContain("tg-webhook-secret");
    const teamJson = JSON.parse(bodyText) as {
      trackerConfig: { hasBotToken: boolean; hasWebhookSecret: boolean };
    };
    expect(teamJson.trackerConfig.hasBotToken).toBe(true);
    expect(teamJson.trackerConfig.hasWebhookSecret).toBe(true);

    // 6. GET /api/crm/tasks/drafts фильтрует по workspaceId
    const draftFindMany = vi.spyOn(prisma.taskDraft, "findMany").mockResolvedValue([] as never);
    const rDraftsGet = await GET_DRAFTS(
      new Request("http://localhost/api/crm/tasks/drafts?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rDraftsGet.status).toBe(200);
    expect(draftFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ workspaceId: "tenant_a" }) })
    );
  });

  it("fail-closed защита webhook Telegram и cron-раннера напоминаний", async () => {
    // Webhook без настроенного секрета -> 403 (fail-closed)
    delete process.env.TELEGRAM_TASKS_WEBHOOK_SECRET;
    const rNoSecret = await POST_TELEGRAM_WEBHOOK(
      new Request("http://localhost/api/webhooks/telegram/tasks", {
        method: "POST",
        body: "{}",
      })
    );
    expect(rNoSecret.status).toBe(403);

    // Webhook с неверным токеном -> 403
    process.env.TELEGRAM_TASKS_WEBHOOK_SECRET = "tg-webhook-secret";
    const rBadToken = await POST_TELEGRAM_WEBHOOK(
      new Request("http://localhost/api/webhooks/telegram/tasks", {
        method: "POST",
        headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong-token" },
        body: "{}",
      })
    );
    expect(rBadToken.status).toBe(403);

    // Cron без настроенного ключа -> 503
    delete process.env.CRM_OUTBOX_CRON_KEY;
    delete process.env.INTERNAL_API_KEY;
    const rCronNoKey = await POST_REMINDERS(
      new Request("http://localhost/api/internal/crm/tasks/reminders", {
        method: "POST",
      })
    );
    expect(rCronNoKey.status).toBe(503);

    // Cron с неверным ключом -> 401
    process.env.CRM_OUTBOX_CRON_KEY = "cron-secret-key";
    const rCronBadKey = await POST_REMINDERS(
      new Request("http://localhost/api/internal/crm/tasks/reminders", {
        method: "POST",
        headers: { "X-API-Key": "bad-key" },
      })
    );
    expect(rCronBadKey.status).toBe(401);
  });

  it("идемпотентность confirmTaskDraft, callback_query и проверка TTL черновика", async () => {
    const now = new Date("2026-12-22T10:00:00Z");

    // 1. Повторное подтверждение (уже confirmed) возвращает существующую задачу без дублирования
    vi.spyOn(prisma.taskDraft, "findUnique").mockResolvedValueOnce({
      id: "draft-confirmed",
      workspaceId: "tenant_a",
      chatId: "-1001",
      messageId: "42",
      title: "Отправить КП",
      assigneeUserId: "u1",
      assigneeHandle: "ivan",
      dueAt: new Date("2026-12-23T10:00:00Z"),
      confidence: 0.9,
      status: "confirmed",
      confirmedTaskId: "task-existing",
      expiresAt: new Date("2026-12-23T10:00:00Z"),
    } as never);
    vi.spyOn(prisma.crmTask, "findUnique").mockResolvedValueOnce({
      id: "task-existing",
      workspaceId: "tenant_a",
      title: "Отправить КП",
    } as never);
    const createSpy = vi.spyOn(prisma.crmTask, "create");

    const resIdemp = await confirmTaskDraft({
      draftId: "draft-confirmed",
      workspaceId: "tenant_a",
      now,
    });
    expect(resIdemp.ok).toBe(true);
    if (resIdemp.ok) {
      expect(resIdemp.alreadyProcessed).toBe(true);
      expect(resIdemp.taskId).toBe("task-existing");
    }
    expect(createSpy).not.toHaveBeenCalled();

    // 2. Истёкший TTL черновика -> статус expired и 410
    vi.spyOn(prisma.taskDraft, "findUnique").mockResolvedValueOnce({
      id: "draft-expired",
      workspaceId: "tenant_a",
      chatId: "-1001",
      messageId: "43",
      title: "Проверить оплату",
      assigneeUserId: "u1",
      assigneeHandle: "ivan",
      dueAt: null,
      confidence: 0.85,
      status: "pending",
      confirmedTaskId: null,
      expiresAt: new Date("2026-12-22T09:00:00Z"),
    } as never);
    const updateDraftSpy = vi.spyOn(prisma.taskDraft, "updateMany").mockResolvedValueOnce({
      count: 1,
    } as never);

    const resExpired = await confirmTaskDraft({
      draftId: "draft-expired",
      workspaceId: "tenant_a",
      now,
    });
    expect(resExpired.ok).toBe(false);
    if (!resExpired.ok) {
      expect(resExpired.status).toBe(410);
    }
    expect(updateDraftSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "draft-expired", status: "pending" }),
        data: expect.objectContaining({ status: "expired" }),
      })
    );

    // 3. Повторный callback_query task_confirm:<draftId> отвечает answerCallbackQuery и не создаёт дубль
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 }));
    vi.spyOn(prisma.workspaceModule, "findMany").mockResolvedValue([
      {
        workspaceId: "tenant_a",
        moduleKey: "telegram_task_tracker",
        enabled: true,
        config: { chatId: "-1001" },
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      workspaceId: "tenant_a",
      moduleKey: "telegram_task_tracker",
      enabled: true,
      config: { chatId: "-1001" },
    } as never);
    vi.spyOn(prisma.taskDraft, "findUnique").mockResolvedValueOnce({
      id: "draft-confirmed",
      workspaceId: "tenant_a",
      chatId: "-1001",
      messageId: "42",
      title: "Отправить КП",
      assigneeUserId: "u1",
      assigneeHandle: "ivan",
      dueAt: null,
      confidence: 0.9,
      status: "confirmed",
      confirmedTaskId: "task-existing",
      expiresAt: new Date("2026-12-23T10:00:00Z"),
    } as never);
    vi.spyOn(prisma.crmTask, "findUnique").mockResolvedValueOnce({
      id: "task-existing",
      workspaceId: "tenant_a",
      title: "Отправить КП",
    } as never);

    const cbRes = await handleTelegramTaskCallback({
      workspaceId: "tenant_a",
      callbackQueryId: "cb-1",
      data: "task_confirm:draft-confirmed",
      config: {
        enabled: true,
        chatId: "-1001",
        managerChatId: "-100999",
        botTokenRef: "TELEGRAM_TRACKER_BOT_TOKEN",
        botToken: "123456:SUPER_SECRET_BOT_TOKEN",
        botUsername: "test_bot",
        reminderCooldownHours: 4,
        draftTtlHours: 24,
      },
    });
    expect(cbRes.ok).toBe(true);
    expect(cbRes.answerText).toBe("Уже обработано");
    expect(createSpy).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/answerCallbackQuery"),
      expect.anything()
    );
  });

  it("fallback LLM при парсинге задачи из чата", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    // LLM вернул невалидный JSON -> должен сработать детерминированный fallback
    const llmFetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "невалидный текст без JSON" } }],
        }),
        { status: 200 }
      )
    );

    const parsed = await parseTaskMessageWithLlm(
      "/task @ivan_sales Подготовить отчёт до завтра 18:00",
      undefined,
      new Date("2026-12-22T09:00:00Z")
    );
    expect(llmFetchSpy).toHaveBeenCalledTimes(1);
    expect(parsed.usedFallback).toBe(true);
    expect(parsed.assigneeHandle).toBe("ivan_sales");
    expect(parsed.title).toContain("Подготовить отчёт");
    expect(parsed.dueAt).not.toBeNull();
  });

  it("cooldown пингов, эскалации и устойчивость к 429/ошибкам Telegram", async () => {
    const now = new Date("2026-12-22T12:00:00Z");

    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      workspaceId: "tenant_a",
      moduleKey: "telegram_task_tracker",
      enabled: true,
      config: {
        chatId: "-1001",
        managerChatId: "-100999",
        reminderCooldownHours: 4,
      },
    } as never);

    // Задача 1: в cooldown (пинг 1 час назад) -> не пингуется
    // Задача 2: готова к пингу и эскалации, но Telegram вернёт 429 -> батч не падает
    vi.spyOn(prisma.crmTask, "findMany").mockResolvedValue([
      {
        id: "t-cooldown",
        workspaceId: "tenant_a",
        title: "В cooldown",
        completed: false,
        dueAt: new Date("2026-12-22T11:30:00Z"),
        assignedToId: "u1",
        lastReminderSentAt: new Date("2026-12-22T11:00:00Z"),
        escalationSentAt: null,
      },
      {
        id: "t-due",
        workspaceId: "tenant_a",
        title: "Позвонить клиенту",
        completed: false,
        dueAt: new Date("2026-12-22T08:00:00Z"),
        assignedToId: "u1",
        lastReminderSentAt: null,
        escalationSentAt: null,
      },
    ] as never);

    vi.spyOn(prisma.tenantUser, "findMany").mockResolvedValue([
      { id: "u1", name: "Иван", telegramUsername: "ivan_sales" },
    ] as never);

    const updateTaskSpy = vi.spyOn(prisma.crmTask, "update").mockResolvedValue({} as never);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: false, description: "Too Many Requests" }), {
        status: 429,
      })
    );

    const res = await runTaskRemindersAndEscalations({ workspaceId: "tenant_a", now });
    expect(res.remindersSent).toBe(0);
    expect(res.escalationsSent).toBe(0);
    expect(res.errors.length).toBeGreaterThanOrEqual(1);
    // При 429 не помечаем lastReminderSentAt как отправленное
    expect(updateTaskSpy).not.toHaveBeenCalled();

    // Проверка deliverStandupDigestToTelegram при 429
    const digestDelivery = await deliverStandupDigestToTelegram({
      workspaceId: "tenant_a",
      summaryText: "Планёрка (Пн): сделок 5",
    });
    expect(digestDelivery.attempted).toBe(true);
    expect(digestDelivery.sent).toBe(false);
    expect(digestDelivery.error).toContain("429");

    // Cron scheduled digests не падает при ошибке доставки в Telegram
    vi.spyOn(prisma.tenantUser, "findMany").mockResolvedValue([] as never);
    vi.spyOn(prisma.deal, "findMany").mockResolvedValue([] as never);
    vi.spyOn(prisma.dealStageHistory, "findMany").mockResolvedValue([] as never);
    vi.spyOn(prisma.crmTask, "findMany").mockResolvedValue([] as never);
    vi.spyOn(prisma.standupDigest, "create").mockResolvedValue({
      id: "dig-cron-1",
      payloadJson: { summaryText: "Планёрка (Пн): сделок 0" },
    } as never);

    const cronRes = await POST_SCHEDULED_DIGESTS(
      new Request("http://localhost/api/internal/crm/digests/scheduled", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-API-Key": "cron-secret-key",
        },
        body: JSON.stringify({ workspaceId: "tenant_a", digestType: "monday" }),
      })
    );
    expect(cronRes.status).toBe(200);
    const cronJson = (await cronRes.json()) as {
      ok: boolean;
      generated: Array<{ telegramDelivery: { attempted: boolean; sent: boolean; error?: string } }>;
    };
    expect(cronJson.ok).toBe(true);
    expect(cronJson.generated[0]?.telegramDelivery.attempted).toBe(true);
    expect(cronJson.generated[0]?.telegramDelivery.sent).toBe(false);
  });
});
