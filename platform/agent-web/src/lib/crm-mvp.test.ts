import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as GET_WORKSPACE_MODULES } from "@/app/api/admin/workspace-modules/route";
import {
  DELETE as DELETE_DEAL,
  GET as GET_DEAL_DETAIL,
  PATCH as PATCH_DEAL,
} from "@/app/api/crm/deals/[id]/route";
import { GET as GET_DEALS_EXPORT } from "@/app/api/crm/deals/export/route";
import { GET as GET_DEALS, POST as POST_DEALS } from "@/app/api/crm/deals/route";
import { POST as POST_INGEST } from "@/app/api/crm/ingest/route";
import { enqueueCrmOutboxEvent } from "./crm-integrations";
import {
  exportDealsCsvForActor,
  ingestCrmLeadEvent,
  listDealsForActor,
} from "./crm-service";
import { prisma } from "./prisma";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("CRM MVP v1: изоляция, RBAC, идемпотентность и адаптер интеграций", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ["CRM_SERVICE_TOKEN", "SUPERADMIN_EMAILS", "PLATFORM_ADMIN_API_KEY"]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-test-service-token";
    process.env.SUPERADMIN_EMAILS = "superadmin@platform.io";
    process.env.PLATFORM_ADMIN_API_KEY = "platform-secret-key";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearWorkspaceModuleCache();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("изоляция тенантов: запрос чужого workspaceId возвращает 403, а чужая сделка -> 404", async () => {
    const resCrossWs = await GET_DEALS(
      new Request("http://localhost/api/crm/deals?workspaceId=tenant_b", {
        headers: {
          Authorization: "Bearer crm-test-service-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(resCrossWs.status).toBe(403);

    vi.spyOn(prisma.deal, "findUnique").mockResolvedValue({
      id: "deal-b1",
      workspaceId: "tenant_b",
      assignedToId: null,
      lead: {},
      stageHistory: [],
      conversation: null,
    } as never);

    const resCrossDeal = await GET_DEAL_DETAIL(
      new Request("http://localhost/api/crm/deals/deal-b1", {
        headers: {
          Authorization: "Bearer crm-test-service-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      }),
      { params: Promise.resolve({ id: "deal-b1" }) }
    );
    expect(resCrossDeal.status).toBe(404);
  });

  it("RBAC: viewer не может создавать/менять, manager не может менять чужую сделку, а роли CRM не проходят в superadmin", async () => {
    const viewerPost = await POST_DEALS(
      new Request("http://localhost/api/crm/deals", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-test-service-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
        body: JSON.stringify({ title: "Попытка viewer" }),
      })
    );
    expect(viewerPost.status).toBe(403);

    const viewerIngest = await POST_INGEST(
      new Request("http://localhost/api/crm/ingest", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-test-service-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
        body: JSON.stringify({ eventId: "ev-1", source: "web" }),
      })
    );
    expect(viewerIngest.status).toBe(403);

    vi.spyOn(prisma.deal, "findUnique").mockResolvedValue({
      id: "deal-1",
      workspaceId: "tenant_a",
      stage: "new",
      assignedToId: "manager-2",
    } as never);

    const managerPatchOther = await PATCH_DEAL(
      new Request("http://localhost/api/crm/deals/deal-1", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-test-service-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-User-Id": "manager-1",
          "X-Crm-Role": "manager",
        },
        body: JSON.stringify({ stage: "qualified" }),
      }),
      { params: Promise.resolve({ id: "deal-1" }) }
    );
    expect(managerPatchOther.status).toBe(403);

    // Роли CRM не имеют доступа к /api/admin/workspace-modules
    const superadminCheck = await GET_WORKSPACE_MODULES(
      new Request("http://localhost/api/admin/workspace-modules?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-test-service-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(superadminCheck.status).toBe(403);
  });

  it("идемпотентность приёма лида по eventId и сохранение атрибуции", async () => {
    vi.spyOn(prisma.lead, "findUnique").mockResolvedValueOnce(null);
    vi.spyOn(prisma.deal, "findUnique").mockResolvedValueOnce({
      id: "deal-existing",
      leadId: "lead-existing",
    } as never);

    const dup = await ingestCrmLeadEvent({
      workspaceId: "tenant_a",
      eventId: "wa:wamid.dup",
      source: "whatsapp",
      platformUserId: "77011234567",
      adId: "ad_1",
      ctwaClid: "ctwa_1",
    });
    expect(dup).toEqual({
      duplicate: true,
      leadId: "lead-existing",
      dealId: "deal-existing",
    });
  });

  it("смена стадии пишет историю DealStageHistory и событие в CrmOutbox", async () => {
    vi.spyOn(prisma.deal, "findUnique").mockResolvedValue({
      id: "deal-1",
      workspaceId: "tenant_a",
      stage: "new",
      assignedToId: "manager-1",
      amount: 15000,
      currency: "KZT",
      adId: "ad_77",
      ctwaClid: "ctwa_77",
    } as never);

    const historyCreate = vi.fn().mockResolvedValue({ id: "hist-1" });
    const dealUpdate = vi.fn().mockResolvedValue({
      id: "deal-1",
      stage: "qualified",
      amount: 15000,
      currency: "KZT",
      adId: "ad_77",
      ctwaClid: "ctwa_77",
      updatedAt: new Date("2026-12-21T04:00:00Z"),
    });

    vi.spyOn(prisma, "$transaction").mockImplementation(async (fn: unknown) => {
      const tx = {
        deal: { update: dealUpdate },
        dealStageHistory: { create: historyCreate },
      };
      return (fn as (t: typeof tx) => Promise<unknown>)(tx);
    });

    const outboxFind = vi.spyOn(prisma.crmOutbox, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([] as never);
    const outboxCreate = vi
      .spyOn(prisma.crmOutbox, "create")
      .mockResolvedValue({ id: "outbox-1" } as never);

    const res = await PATCH_DEAL(
      new Request("http://localhost/api/crm/deals/deal-1", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-test-service-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-User-Id": "manager-1",
          "X-Crm-User-Email": "m1@tenant.ru",
          "X-Crm-Role": "manager",
        },
        body: JSON.stringify({ stage: "qualified", stageNote: "Согласовали созвон" }),
      }),
      { params: Promise.resolve({ id: "deal-1" }) }
    );

    expect(res.status).toBe(200);
    expect(historyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        dealId: "deal-1",
        fromStage: "new",
        toStage: "qualified",
        changedBy: "m1@tenant.ru",
        note: "Согласовали созвон",
      }),
    });
    expect(outboxFind).toHaveBeenCalledTimes(1);
    expect(outboxCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "tenant_a",
        eventType: "deal.stage_changed",
      }),
      select: { id: true },
    });
  });

  it("экспорт CSV экранирует формулы и outbox идемпотентен", async () => {
    vi.spyOn(prisma.deal, "findMany").mockResolvedValue([
      {
        id: "d1",
        createdAt: new Date("2026-12-21T00:00:00Z"),
        stage: "won",
        title: "=SUM(A1:A2)",
        amount: 50000,
        currency: "KZT",
        source: "whatsapp",
        adId: "ad_1",
        campaignId: "camp_1",
        ctwaClid: "ctwa_1",
        assignedToId: "m1",
        lead: { name: "+77011234567", phone: "77011234567" },
      },
    ] as never);

    const csv = await exportDealsCsvForActor({
      workspaceId: "tenant_a",
      userId: "admin-1",
      email: "admin@tenant.ru",
      role: "admin",
    });
    expect(csv).toContain("\"'=SUM(A1:A2)\"");

    vi.spyOn(prisma.crmOutbox, "findUnique").mockResolvedValue({ id: "ex-1" } as never);
    const outRes = await enqueueCrmOutboxEvent({
      workspaceId: "tenant_a",
      eventType: "deal.created",
      idempotencyKey: "same-key",
      payload: {},
    });
    expect(outRes).toEqual({ queued: false, id: "ex-1" });
  });

  it("при выключенном модуле crm_core все API сделок возвращают 403", async () => {
    clearWorkspaceModuleCache();
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: false,
      config: null,
    } as never);

    const headers = {
      Authorization: "Bearer crm-test-service-token",
      "X-Crm-Workspace-Id": "tenant_no_crm",
      "X-Crm-Role": "admin",
    };

    const getList = await GET_DEALS(
      new Request("http://localhost/api/crm/deals", { headers })
    );
    expect(getList.status).toBe(403);

    const postCreate = await POST_DEALS(
      new Request("http://localhost/api/crm/deals", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Новая сделка" }),
      })
    );
    expect(postCreate.status).toBe(403);

    const getOne = await GET_DEAL_DETAIL(
      new Request("http://localhost/api/crm/deals/deal-1", { headers }),
      { params: Promise.resolve({ id: "deal-1" }) }
    );
    expect(getOne.status).toBe(403);

    const patchOne = await PATCH_DEAL(
      new Request("http://localhost/api/crm/deals/deal-1", {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "qualified" }),
      }),
      { params: Promise.resolve({ id: "deal-1" }) }
    );
    expect(patchOne.status).toBe(403);

    const deleteOne = await DELETE_DEAL(
      new Request("http://localhost/api/crm/deals/deal-1", {
        method: "DELETE",
        headers,
      }),
      { params: Promise.resolve({ id: "deal-1" }) }
    );
    expect(deleteOne.status).toBe(403);

    const getExport = await GET_DEALS_EXPORT(
      new Request("http://localhost/api/crm/deals/export", { headers })
    );
    expect(getExport.status).toBe(403);
  });

  it("ingestCrmLeadEvent сохраняет notes при создании сделки и дополняет при повторном обращении", async () => {
    vi.spyOn(prisma.lead, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.deal, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.lead, "findFirst").mockResolvedValue({
      id: "lead-notes-1",
      workspaceId: "tenant_a",
      name: "Айгерим",
      phone: "77011234567",
      email: null,
      username: null,
      attrSource: "web",
      adId: null,
      campaignId: null,
      ctwaClid: null,
      notes: "Первое обращение",
    } as never);
    const leadUpdateSpy = vi.spyOn(prisma.lead, "update").mockResolvedValue({
      id: "lead-notes-1",
      workspaceId: "tenant_a",
      name: "Айгерим",
      adId: null,
      campaignId: null,
      ctwaClid: null,
    } as never);
    vi.spyOn(prisma.deal, "findFirst").mockResolvedValue(null);
    const dealCreateSpy = vi.fn().mockResolvedValue({ id: "deal-notes-1" });
    vi.spyOn(prisma, "$transaction").mockImplementation(async (fn: unknown) => {
      const tx = {
        deal: { create: dealCreateSpy },
        dealStageHistory: { create: vi.fn().mockResolvedValue({ id: "h1" }) },
      };
      return (fn as (t: typeof tx) => Promise<unknown>)(tx);
    });

    await ingestCrmLeadEvent({
      workspaceId: "tenant_a",
      eventId: "catalog:notes:1",
      source: "web",
      phone: "+77011234567",
      title: "Заявка с каталога",
      notes: "Выбранные решения: CRM, AI-продавец",
    });

    expect(leadUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          notes: "Первое обращение\n---\nВыбранные решения: CRM, AI-продавец",
        }),
      })
    );
    expect(dealCreateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          notes: "Выбранные решения: CRM, AI-продавец",
        }),
      })
    );
  });

  it("фильтрует сделки по дате YYYY-MM-DD (включая конец дня) и игнорирует невалидные даты", async () => {
    const findSpy = vi.spyOn(prisma.deal, "findMany").mockResolvedValue([]);
    const actor = {
      userId: "admin-1",
      email: "admin@maydi.net",
      workspaceId: "tenant_a",
      role: "admin" as const,
      authSource: "session" as const,
    };

    await listDealsForActor(actor, {
      dateFrom: "2027-01-01",
      dateTo: "2027-01-02",
    });

    expect(findSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "tenant_a",
          createdAt: {
            gte: new Date("2027-01-01T00:00:00.000Z"),
            lte: new Date("2027-01-02T23:59:59.999Z"),
          },
        }),
      })
    );

    await listDealsForActor(actor, {
      dateFrom: "not-a-date",
      dateTo: "invalid",
    });

    const lastCallArg = findSpy.mock.calls.at(-1)?.[0] as {
      where?: { createdAt?: unknown };
    };
    expect(lastCallArg?.where?.createdAt).toBeUndefined();
  });
});
