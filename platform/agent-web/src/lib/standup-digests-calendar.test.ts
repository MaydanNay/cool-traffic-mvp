import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as GET_DIGESTS, POST as POST_DIGEST } from "@/app/api/crm/digests/route";
import { POST as POST_SCHEDULED_DIGESTS } from "@/app/api/internal/crm/digests/scheduled/route";
import { processCrmOutboxBatch } from "./crm-integrations";
import { prisma } from "./prisma";
import { buildManagerMetrics } from "./standup-digest-service";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("Сводки к планёркам и google_calendar_sync", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of ["CRM_SERVICE_TOKEN", "CRM_OUTBOX_CRON_KEY", "INTERNAL_API_KEY"]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("изоляция тенантов и RBAC на /api/crm/digests", async () => {
    const rCross = await GET_DIGESTS(
      new Request("http://localhost/api/crm/digests?workspaceId=tenant_b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rCross.status).toBe(403);

    const rViewer = await GET_DIGESTS(
      new Request("http://localhost/api/crm/digests?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
      })
    );
    expect(rViewer.status).toBe(403);

    const rMgrPost = await POST_DIGEST(
      new Request("http://localhost/api/crm/digests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "manager",
        },
        body: JSON.stringify({ digestType: "monday" }),
      })
    );
    expect(rMgrPost.status).toBe(403);

    // Manager видит только свой блок в payloadJson.managers
    vi.spyOn(prisma.standupDigest, "findMany").mockResolvedValue([
      {
        id: "dig-1",
        workspaceId: "tenant_a",
        digestType: "monday",
        payloadJson: {
          managers: [
            { managerId: "mgr-1", managerName: "Анна", dealsCount: 5 },
            { managerId: "mgr-2", managerName: "Иван", dealsCount: 8 },
          ],
        },
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue(null);

    const rMgrGet = await GET_DIGESTS(
      new Request("http://localhost/api/crm/digests?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-User-Id": "mgr-1",
          "X-Crm-Role": "manager",
        },
      })
    );
    expect(rMgrGet.status).toBe(200);
    const mgrBody = (await rMgrGet.json()) as {
      digests: Array<{ payloadJson: { managers: Array<{ managerId: string }> } }>;
    };
    expect(mgrBody.digests[0].payloadJson.managers).toHaveLength(1);
    expect(mgrBody.digests[0].payloadJson.managers[0].managerId).toBe("mgr-1");
  });

  it("расчёт метрик по менеджерам (закрытые, просроченные задачи, qualified/won, план/факт)", () => {
    const periodFrom = new Date("2026-12-14T00:00:00Z");
    const periodTo = new Date("2026-12-21T00:00:00Z");
    const now = new Date("2026-12-21T06:00:00Z");

    const { totals, managers } = buildManagerMetrics({
      users: [{ id: "m1", name: "Анна", email: "anna@t.ru" }],
      deals: [
        { id: "d1", assignedToId: "m1", stage: "won", amount: 10000 },
        { id: "d2", assignedToId: "m1", stage: "qualified", amount: 5000 },
      ],
      stageTransitions: [
        { dealId: "d1", toStage: "won" },
        { dealId: "d2", toStage: "qualified" },
      ],
      tasks: [
        {
          id: "t1",
          assignedToId: "m1",
          completed: true,
          dueAt: new Date("2026-12-18T10:00:00Z"),
          updatedAt: new Date("2026-12-18T09:00:00Z"),
        },
        {
          id: "t2",
          assignedToId: "m1",
          completed: false,
          dueAt: new Date("2026-12-19T10:00:00Z"), // просрочена
          updatedAt: new Date("2026-12-17T10:00:00Z"),
        },
        {
          id: "t3",
          assignedToId: "m1",
          completed: false,
          dueAt: new Date("2026-12-22T10:00:00Z"), // активна
          updatedAt: new Date("2026-12-20T10:00:00Z"),
        },
      ],
      periodFrom,
      periodTo,
      now,
      targetDeals: 5,
      targetWon: 2,
    });

    expect(totals.dealsCount).toBe(2);
    expect(totals.qualifiedCount).toBe(1);
    expect(totals.wonCount).toBe(1);
    expect(totals.wonAmount).toBe(10000);
    expect(totals.completedTasks).toBe(1);
    expect(totals.overdueTasks).toBe(1);
    expect(totals.activeTasks).toBe(1);
    expect(managers[0].deviationDeals).toBe(-3);
    expect(managers[0].deviationWon).toBe(-1);
  });

  it("адаптер google_calendar: skipped при выключенном модуле/отсутствии конфига, ретрай при 429/5xx", async () => {
    vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
    const outboxUpdate = vi.spyOn(prisma.crmOutbox, "update").mockResolvedValue({} as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    // 1. Модуль выключен -> skipped
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValueOnce([
      {
        id: "gc-1",
        workspaceId: "tenant_a",
        target: "google_calendar",
        eventType: "crm_task_sync",
        idempotencyKey: "crm-task:1",
        payload: { taskId: "t1", summary: "Созвон" },
        attempts: 0,
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue(null);

    const s1 = await processCrmOutboxBatch({ limit: 10 });
    expect(s1.skipped).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. Модуль включён, но нет конфига -> skipped
    clearWorkspaceModuleCache();
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValueOnce([
      {
        id: "gc-2",
        workspaceId: "tenant_a",
        target: "google_calendar",
        eventType: "standup_slot_sync",
        idempotencyKey: "standup:1",
        payload: { summary: "Планёрка" },
        attempts: 0,
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {},
    } as never);

    const s2 = await processCrmOutboxBatch({ limit: 10 });
    expect(s2.skipped).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();

    // 3. Модуль и конфиг есть, но Google Calendar отвечает 429 -> failed, retried=1
    clearWorkspaceModuleCache();
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValueOnce([
      {
        id: "gc-3",
        workspaceId: "tenant_a",
        target: "google_calendar",
        eventType: "crm_task_sync",
        idempotencyKey: "crm-task:2",
        payload: { taskId: "t2", summary: "Демо" },
        attempts: 0,
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: { calendarId: "primary", accessToken: "ya29.test" },
    } as never);
    fetchMock.mockResolvedValue(new Response("rate limit", { status: 429 }));

    const s3 = await processCrmOutboxBatch({ limit: 10 });
    expect(s3.failed).toBe(1);
    expect(s3.retried).toBe(1);
    expect(outboxUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "gc-3" },
        data: expect.objectContaining({ status: "failed", attempts: 1 }),
      })
    );
  });

  it("fail-closed защита POST /api/internal/crm/digests/scheduled", async () => {
    delete process.env.CRM_OUTBOX_CRON_KEY;
    delete process.env.INTERNAL_API_KEY;

    const rNoConf = await POST_SCHEDULED_DIGESTS(
      new Request("http://localhost/api/internal/crm/digests/scheduled", { method: "POST" })
    );
    expect(rNoConf.status).toBe(403);

    process.env.CRM_OUTBOX_CRON_KEY = "cron-secret";
    const rNoAuth = await POST_SCHEDULED_DIGESTS(
      new Request("http://localhost/api/internal/crm/digests/scheduled", { method: "POST" })
    );
    expect(rNoAuth.status).toBe(401);

    const rBadAuth = await POST_SCHEDULED_DIGESTS(
      new Request("http://localhost/api/internal/crm/digests/scheduled", {
        method: "POST",
        headers: { "X-API-Key": "wrong" },
      })
    );
    expect(rBadAuth.status).toBe(403);
  });

  it("google_calendar: работает через общий service_account (JWT -> access_token + кэш)", async () => {
    const crypto = await import("node:crypto");
    const { clearGoogleServiceAccountTokenCache } = await import("@/lib/integrations/google/service-account");
    clearGoogleServiceAccountTokenCache();
    clearWorkspaceModuleCache();

    const { privateKey } = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValueOnce([
      {
        id: "gc-sa-1",
        workspaceId: "tenant_sa",
        target: "google_calendar",
        eventType: "crm_task_sync",
        idempotencyKey: "crm-task:sa-1",
        payload: { taskId: "t-sa", summary: "Созвон через Service Account" },
        attempts: 0,
      },
    ] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        calendarId: "owner@example.com",
        serviceAccountJson: {
          client_email: "bot@test-project.iam.gserviceaccount.com",
          private_key: privateKey,
        },
      },
    } as never);
    vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
    vi.spyOn(prisma.crmOutbox, "update").mockResolvedValue({} as never);
    vi.spyOn(prisma.crmTask, "updateMany").mockResolvedValue({ count: 1 } as never);

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "ya29.sa-jwt-token", expires_in: 3600 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("googleapis.com/calendar/v3/calendars/")) {
        return new Response(JSON.stringify({ id: "cal-evt-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const summary = await processCrmOutboxBatch({ limit: 10 });
    expect(summary.failed).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain("oauth2.googleapis.com/token");
    expect(String(fetchMock.mock.calls[1][0])).toContain("googleapis.com/calendar/v3/calendars/owner%40example.com/events");
  });
});
