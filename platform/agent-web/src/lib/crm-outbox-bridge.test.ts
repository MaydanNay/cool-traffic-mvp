import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as PATCH_DEAL } from "@/app/api/crm/deals/[id]/route";
import { GET as GET_OUTBOX } from "@/app/api/crm/outbox/route";
import { POST as POST_PROCESS_OUTBOX } from "@/app/api/internal/crm/outbox/process/route";
import { flushCalendarOutbox, flushCrmOutbox, processCrmOutboxBatch } from "./crm-integrations";
import { prisma } from "./prisma";
import { clearWorkspaceModuleCache } from "./workspace-modules";
import { startOutboxWorker } from "@/lib/outbox-worker";

describe("CrmOutbox runner, изоляция и мост стадий CRM -> cool-traffic-mvp", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of [
      "CRM_OUTBOX_CRON_KEY",
      "INTERNAL_API_KEY",
      "CRM_SERVICE_TOKEN",
      "COOL_TRAFFIC_URL",
      "COOL_TRAFFIC_ENABLED",
      "COOL_TRAFFIC_API_KEY",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
    process.env.COOL_TRAFFIC_URL = "http://cool-traffic:8000";
    process.env.COOL_TRAFFIC_ENABLED = "true";
    process.env.COOL_TRAFFIC_API_KEY = "ct-secret";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("fail-closed защита POST /api/internal/crm/outbox/process", async () => {
    delete process.env.CRM_OUTBOX_CRON_KEY;
    delete process.env.INTERNAL_API_KEY;

    const rNoConfig = await POST_PROCESS_OUTBOX(
      new Request("http://localhost/api/internal/crm/outbox/process", { method: "POST" })
    );
    expect(rNoConfig.status).toBe(403);

    process.env.CRM_OUTBOX_CRON_KEY = "cron-key-123";

    const rNoHeader = await POST_PROCESS_OUTBOX(
      new Request("http://localhost/api/internal/crm/outbox/process", { method: "POST" })
    );
    expect(rNoHeader.status).toBe(401);

    const rBadHeader = await POST_PROCESS_OUTBOX(
      new Request("http://localhost/api/internal/crm/outbox/process", {
        method: "POST",
        headers: { "X-API-Key": "wrong" },
      })
    );
    expect(rBadHeader.status).toBe(403);

    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([]);
    const rOk = await POST_PROCESS_OUTBOX(
      new Request("http://localhost/api/internal/crm/outbox/process", {
        method: "POST",
        headers: { "X-API-Key": "cron-key-123", "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 10, workspaceId: "tenant_a" }),
      })
    );
    expect(rOk.status).toBe(200);
    const body = (await rOk.json()) as { ok: boolean; processed: number };
    expect(body.ok).toBe(true);
    expect(body.processed).toBe(0);
  });

  it("изоляция GET /api/crm/outbox: чужой workspace -> 403, manager/viewer -> 403, admin -> 200", async () => {
    const rCross = await GET_OUTBOX(
      new Request("http://localhost/api/crm/outbox?workspaceId=tenant_b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rCross.status).toBe(403);

    for (const role of ["manager", "viewer"] as const) {
      const rRole = await GET_OUTBOX(
        new Request("http://localhost/api/crm/outbox?workspaceId=tenant_a", {
          headers: {
            Authorization: "Bearer crm-svc-token",
            "X-Crm-Workspace-Id": "tenant_a",
            "X-Crm-Role": role,
          },
        })
      );
      expect(rRole.status).toBe(403);
    }

    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.crmOutbox, "groupBy").mockResolvedValue([] as never);
    const rAdmin = await GET_OUTBOX(
      new Request("http://localhost/api/crm/outbox?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rAdmin.status).toBe(200);
  });

  it("ставит событие в CrmOutbox (cool_traffic_capi) при переходе в qualified/won только когда оба модуля включены", async () => {
    vi.spyOn(prisma.deal, "findUnique").mockResolvedValue({
      id: "deal-100",
      workspaceId: "tenant_a",
      stage: "new",
      assignedToId: "m1",
      amount: 25000,
      currency: "KZT",
      source: "whatsapp",
      adId: "ad_999",
      campaignId: "camp_1",
      ctwaClid: "ctwa_999",
      lead: {
        phone: "77011234567",
        platformUserId: "77011234567",
        attrSource: "whatsapp",
        adId: "ad_999",
        campaignId: "camp_1",
        ctwaClid: "ctwa_999",
      },
    } as never);

    vi.spyOn(prisma, "$transaction").mockImplementation(async (fn: unknown) => {
      const tx = {
        deal: {
          update: vi.fn().mockResolvedValue({
            id: "deal-100",
            stage: "won",
            amount: 25000,
            currency: "KZT",
            source: "whatsapp",
            adId: "ad_999",
            campaignId: "camp_1",
            ctwaClid: "ctwa_999",
            updatedAt: new Date("2026-12-21T06:00:00Z"),
          }),
        },
        dealStageHistory: { create: vi.fn().mockResolvedValue({ id: "h1" }) },
      };
      return (fn as (t: typeof tx) => Promise<unknown>)(tx);
    });

    vi.spyOn(prisma.crmOutbox, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([] as never);
    const outboxCreate = vi
      .spyOn(prisma.crmOutbox, "create")
      .mockResolvedValue({ id: "ob-1" } as never);

    // 1. capi_sync выключен -> cool_traffic_capi НЕ ставится в очередь
    vi.spyOn(prisma.workspaceModule, "findUnique").mockImplementation(
      (args: { where: { workspaceId_moduleKey: { moduleKey: string } } }) => {
        const key = args.where.workspaceId_moduleKey.moduleKey;
        return Promise.resolve({
          enabled: key !== "capi_sync",
          config: null,
        }) as never;
      }
    );

    const resOff = await PATCH_DEAL(
      new Request("http://localhost/api/crm/deals/deal-100", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({ stage: "won" }),
      }),
      { params: Promise.resolve({ id: "deal-100" }) }
    );
    expect(resOff.status).toBe(200);
    expect(outboxCreate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ target: "cool_traffic_capi" }),
      })
    );

    // 2. Оба модуля включены -> ставится cool_traffic_capi с идемпотентным ключом
    clearWorkspaceModuleCache();
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);

    const resOn = await PATCH_DEAL(
      new Request("http://localhost/api/crm/deals/deal-100", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({ stage: "won" }),
      }),
      { params: Promise.resolve({ id: "deal-100" }) }
    );
    expect(resOn.status).toBe(200);
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        target: "cool_traffic_capi",
        idempotencyKey: "deal:deal-100:stage:won",
        eventType: "deal.capi_conversion",
      }),
      select: { id: true },
    });
  });

  it("исправленная сумма закрытой сделки уходит в аналитику, даже если в очереди застряла старая", async () => {
    const deal = { id: "deal-7", workspaceId: "tenant_a", stage: "won", amount: 0, currency: "KZT", adId: "ad_7" };
    vi.spyOn(prisma.deal, "findUnique").mockResolvedValue({ ...deal, lead: { phone: "77011234567" } } as never);
    vi.spyOn(prisma, "$transaction").mockResolvedValue({
      ...deal,
      amount: 150000,
      updatedAt: new Date(1000),
    } as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({ enabled: true, config: null } as never);
    vi.spyOn(prisma.crmOutbox, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([] as never);
    const create = vi.spyOn(prisma.crmOutbox, "create").mockResolvedValue({ id: "ob" } as never);
    const patch = (body: unknown) =>
      PATCH_DEAL(
        new Request("http://localhost/api/crm/deals/deal-7", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer crm-svc-token",
            "X-Crm-Workspace-Id": "tenant_a",
            "X-Crm-Role": "admin",
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ id: "deal-7" }) }
      );

    expect((await patch({ amount: -5 })).status).toBe(400);
    expect(create).not.toHaveBeenCalled();

    expect((await patch({ amount: 150000 })).status).toBe(200);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].data).toMatchObject({
      target: "cool_traffic_capi",
      idempotencyKey: "deal:deal-7:stage:won:1000",
      payload: { event_id: "deal:deal-7:stage:won", value: 150000 },
    });

    // Поздний повтор первого события с нулём отправляет сумму, которая в сделке сейчас
    vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
    vi.spyOn(prisma.crmOutbox, "update").mockResolvedValue({} as never);
    const current = vi.spyOn(prisma.deal, "findMany").mockResolvedValue([{ id: "deal-7", amount: 150000, stage: "won" }] as never);
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([
      {
        id: "ob-old",
        workspaceId: "tenant_a",
        target: "cool_traffic_capi",
        eventType: "deal.capi_conversion",
        idempotencyKey: "deal:deal-7:stage:won",
        payload: { event_id: "deal:deal-7:stage:won", dealId: "deal-7", stage: "won", value: 0, phone: "77011234567" },
        attempts: 1,
      },
    ] as never);
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await processCrmOutboxBatch({ limit: 5 });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).value).toBe(150000);

    // Сделку вернули в работу или удалили: о продаже больше не сообщаем
    for (const deals of [[{ id: "deal-7", amount: 1, stage: "in_progress" }], []]) {
      current.mockResolvedValue(deals as never);
      expect(await processCrmOutboxBatch({ limit: 5 })).toMatchObject({ skipped: 1, succeeded: 0 });
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("возврат сделки из «Успешно» отменяет продажу, если у клиента нет другой успешной", async () => {
    const deal = { id: "deal-8", workspaceId: "tenant_a", leadId: "lead-8", stage: "won", amount: 90000, adId: "ad_8" };
    vi.spyOn(prisma.deal, "findUnique").mockResolvedValue({ ...deal, lead: { phone: "77011234567" } } as never);
    vi.spyOn(prisma, "$transaction").mockResolvedValue({ ...deal, stage: "lost", updatedAt: new Date(2000) } as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({ enabled: true, config: null } as never);
    vi.spyOn(prisma.crmOutbox, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
    vi.spyOn(prisma.crmOutbox, "update").mockResolvedValue({} as never);
    const queue = vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([] as never);
    const create = vi.spyOn(prisma.crmOutbox, "create").mockResolvedValue({ id: "ob" } as never);

    const res = await PATCH_DEAL(
      new Request("http://localhost/api/crm/deals/deal-8", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({ stage: "lost" }),
      }),
      { params: Promise.resolve({ id: "deal-8" }) }
    );
    expect(res.status).toBe(200);
    const row = create.mock.calls.map(([arg]) => arg.data).find((d) => d.target === "cool_traffic_capi");
    expect(row).toMatchObject({
      eventType: "deal.sale_cancelled",
      idempotencyKey: "deal:deal-8:sale_cancelled:2000",
      payload: { stage: "lost", leadId: "lead-8" },
    });

    queue.mockResolvedValue([{ id: "ob", attempts: 0, ...row }] as never);
    const fetchMock = vi.fn().mockImplementation(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    const cancelled = { id: "deal-8", stage: "lost", amount: 90000 };
    const won = vi.spyOn(prisma.deal, "findMany").mockResolvedValue([cancelled] as never);
    await processCrmOutboxBatch({ limit: 5 });
    won.mockResolvedValue([
      cancelled,
      { id: "deal-7", stage: "won", amount: 1, source: null, lead: { attrSource: "instagram" } },
      { id: "deal-9", stage: "won", amount: 50000, currency: "KZT", source: "manual", lead: { adId: "ad_9" } },
    ] as never);
    await processCrmOutboxBatch({ limit: 5 });
    const sent = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(sent).toMatchObject([
      { event_type: "sale_cancelled", stage: "lost" },
      { event_type: "purchase", stage: "won", event_id: "deal:deal-9:stage:won", value: 50000, ad_id: "ad_9" },
    ]);

    // Пока отмена ждала в очереди, сделку закрыли снова: отменять нечего
    won.mockResolvedValue([{ ...cancelled, stage: "won" }] as never);
    expect(await processCrmOutboxBatch({ limit: 5 })).toMatchObject({ skipped: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Закрыли снова, пока отмена была в пути: сразу досылаем продажу
    won.mockReset();
    won.mockResolvedValueOnce([cancelled] as never);
    won.mockResolvedValue([{ ...cancelled, stage: "won" }] as never);
    expect(await processCrmOutboxBatch({ limit: 5 })).toMatchObject({ succeeded: 1 });
    expect(fetchMock.mock.calls.slice(2).map(([, init]) => JSON.parse(init.body).event_type)).toEqual([
      "sale_cancelled",
      "purchase",
    ]);
  });

  it("processCrmOutboxBatch: блокирует отправку при выключенном capi_sync, ретраит при 5xx и пропускает 1c без конфига", async () => {
    vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
    const outboxUpdate = vi
      .spyOn(prisma.crmOutbox, "update")
      .mockResolvedValue({} as never);

    // Кейс 1: capi_sync выключен + 1c без конфига -> оба skipped без падения
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValueOnce([
      {
        id: "ob-capi-off",
        workspaceId: "tenant_a",
        target: "cool_traffic_capi",
        eventType: "deal.capi_conversion",
        idempotencyKey: "deal:1:stage:won",
        payload: { event_id: "deal:1:stage:won", stage: "won", ad_id: "ad_1" },
        attempts: 0,
      },
      {
        id: "ob-1c-noconf",
        workspaceId: "tenant_a",
        target: "1c",
        eventType: "deal.created",
        idempotencyKey: "deal-created:1",
        payload: {},
        attempts: 0,
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue(null);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const s1 = await processCrmOutboxBatch({ limit: 10 });
    expect(s1).toEqual({
      processed: 2,
      succeeded: 0,
      failed: 0,
      retried: 0,
      skipped: 2,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // Кейс 2: оба модуля включены, но cool-traffic-mvp отвечает 502 -> status=failed, retried=1
    clearWorkspaceModuleCache();
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: { project_id: "dental_msk" },
    } as never);
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValueOnce([
      {
        id: "ob-capi-502",
        workspaceId: "tenant_a",
        target: "cool_traffic_capi",
        eventType: "deal.capi_conversion",
        idempotencyKey: "deal:2:stage:qualified",
        payload: {
          event_id: "deal:2:stage:qualified",
          stage: "qualified",
          source: "whatsapp",
          platform_user_id: "77011234567",
          ad_id: "ad_2",
        },
        attempts: 0,
      },
    ] as never);

    fetchMock.mockResolvedValue(new Response("bad gateway", { status: 502 }));

    const s2 = await processCrmOutboxBatch({ limit: 10 });
    expect(s2).toEqual({
      processed: 1,
      succeeded: 0,
      failed: 1,
      retried: 1,
      skipped: 0,
    });
    expect(outboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "ob-capi-502" },
        data: expect.objectContaining({
          status: "failed",
          attempts: 1,
        }),
      })
    );

    // Кейс 3: реклама повторяется и после 5 попыток, но не дольше 7 дней; остальные системы нет
    const DAY = 24 * 60 * 60_000;
    const row = (id: string, target: string, ageDays: number) => ({
      id,
      workspaceId: "tenant_a",
      target,
      eventType: "deal.capi_conversion",
      idempotencyKey: id,
      payload: { stage: "qualified", ad_id: "ad_2" },
      attempts: 20,
      createdAt: new Date(Date.now() - ageDays * DAY),
    });
    const rows = [row("ads-2d", "cool_traffic_capi", 2), row("ads-8d", "cool_traffic_capi", 8), row("hook-2d", "webhook", 2)];
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValueOnce(rows as never);
    vi.stubEnv("CRM_OUTBOX_WEBHOOK_URL", "https://hook.example");
    outboxUpdate.mockClear();
    fetchMock.mockClear();
    expect(await processCrmOutboxBatch({ limit: 10 })).toMatchObject({ failed: 3, retried: 1 });
    vi.unstubAllEnvs();
    const next = outboxUpdate.mock.calls.map(([arg]) => arg.data.nextRetryAt as Date | null);
    expect(next[0]!.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(next.slice(1)).toEqual([null, null]);
    // Дата события остаётся прежней, сколько бы ни длился сбой
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).timestamp).toBe(rows[0].createdAt.toISOString());
  });

  it("очередь отправляется сама раз в минуту и переживает ошибку базы", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const release = vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 0 } as never);
      const queue = vi
        .spyOn(prisma.crmOutbox, "findMany")
        .mockRejectedValueOnce(new Error("db down"))
        .mockResolvedValue([] as never);
      startOutboxWorker();
      startOutboxWorker();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(queue).toHaveBeenCalledTimes(1);
      queue.mockResolvedValueOnce(Array(50).fill({ target: "unknown" }) as never);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(queue).toHaveBeenCalledTimes(3); // полная пачка: сразу берём следующую
      expect(release.mock.calls[0][0]).toMatchObject({
        where: { target: "cool_traffic_capi", status: "processing" },
        data: { status: "failed" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("зависший внешний сервис не держит ответ CRM дольше 3 секунд", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(prisma.crmOutbox, "findMany").mockReturnValue(new Promise(() => {}) as never);
      let done = false;
      void flushCrmOutbox().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(2_900);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("после правки задачи ждём только календарь и до конца", async () => {
    vi.useFakeTimers();
    try {
      let finish: (rows: never) => void = () => {};
      const queue = vi
        .spyOn(prisma.crmOutbox, "findMany")
        .mockReturnValue(new Promise((resolve) => (finish = resolve)) as never);
      let done = false;
      const flush = flushCalendarOutbox().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(9_000);
      expect(done).toBe(false);
      finish([] as never);
      await flush;
      expect(queue.mock.calls[0][0]).toMatchObject({ where: { target: "google_calendar" } });
    } finally {
      vi.useRealTimers();
    }
  });
});
