import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as PATCH_LEAD } from "@/app/api/analytics/leads/[id]/route";
import { GET as GET_OVERVIEW } from "@/app/api/analytics/overview/route";
import { POST as POST_SYNC } from "@/app/api/analytics/sync/route";
import { POST as POST_AMO_WEBHOOK } from "@/app/api/webhooks/amocrm/route";
import { prisma } from "./prisma";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("Сквозная аналитика и Meta CAPI (4-й продукт): RBAC, модули и amoCRM webhook", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of ["CRM_SERVICE_TOKEN", "AMOCRM_WEBHOOK_SECRET"]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
    process.env.AMOCRM_WEBHOOK_SECRET = "amo-secret-123";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearWorkspaceModuleCache();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("при выключенном модуле capi_analytics API возвращает 403", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: false,
      config: null,
    } as never);

    const headers = {
      Authorization: "Bearer crm-svc-token",
      "X-Crm-Workspace-Id": "ws_off",
      "X-Crm-Role": "admin",
    };

    const resOverview = await GET_OVERVIEW(
      new Request("http://localhost/api/analytics/overview", { headers })
    );
    expect(resOverview.status).toBe(403);

    const resPatch = await PATCH_LEAD(
      new Request("http://localhost/api/analytics/leads/1", {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "won", value: 120000 }),
      }),
      { params: Promise.resolve({ id: "1" }) }
    );
    expect(resPatch.status).toBe(403);

    const resSync = await POST_SYNC(
      new Request("http://localhost/api/analytics/sync", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(resSync.status).toBe(403);
  });

  it("viewer получает 403 при смене статуса заявки и запуске синхронизации", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);

    const headers = {
      Authorization: "Bearer crm-svc-token",
      "X-Crm-Workspace-Id": "ws_on",
      "X-Crm-Role": "viewer",
      "Content-Type": "application/json",
    };

    const resPatch = await PATCH_LEAD(
      new Request("http://localhost/api/analytics/leads/1", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ stage: "qualified" }),
      }),
      { params: Promise.resolve({ id: "1" }) }
    );
    expect(resPatch.status).toBe(403);

    const resSync = await POST_SYNC(
      new Request("http://localhost/api/analytics/sync", {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      })
    );
    expect(resSync.status).toBe(403);
  });

  it("вебхук amoCRM защищён fail-closed и ставит идемпотентное событие cool_traffic_capi", async () => {
    delete process.env.AMOCRM_WEBHOOK_SECRET;
    const resNoSecret = await POST_AMO_WEBHOOK(
      new Request("http://localhost/api/webhooks/amocrm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lead_id: "55", stage: "won", price: 150000 }),
      })
    );
    expect(resNoSecret.status).toBe(503);

    process.env.AMOCRM_WEBHOOK_SECRET = "amo-secret-123";
    const resBad = await POST_AMO_WEBHOOK(
      new Request("http://localhost/api/webhooks/amocrm", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Amo-Webhook-Secret": "wrong",
        },
        body: JSON.stringify({ lead_id: "55", stage: "won", price: 150000 }),
      })
    );
    expect(resBad.status).toBe(401);

    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: { qualifiedStatusIds: ["100"], wonStatusIds: ["200"] },
    } as never);
    vi.spyOn(prisma.crmOutbox, "findFirst").mockResolvedValue(null);
    vi.spyOn(prisma.crmOutbox, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([] as never);
    const createSpy = vi
      .spyOn(prisma.crmOutbox, "create")
      .mockResolvedValue({ id: "ob-amo-1" } as never);

    const resOk = await POST_AMO_WEBHOOK(
      new Request("http://localhost/api/webhooks/amocrm", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Amo-Webhook-Secret": "amo-secret-123",
        },
        body: JSON.stringify({
          workspaceId: "tenant_amo",
          lead_id: "55",
          status_id: "200",
          price: 185000,
          phone: "+77015554433",
        }),
      })
    );
    expect(resOk.status).toBe(200);
    const json = (await resOk.json()) as { queued: boolean; stage: string; idempotencyKey: string };
    expect(json.queued).toBe(true);
    expect(json.stage).toBe("won");
    expect(json.idempotencyKey).toBe("amocrm:tenant_amo:55:won");
    expect(createSpy).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "tenant_amo",
        target: "cool_traffic_capi",
        eventType: "purchase",
      }),
      select: { id: true },
    });
  });
});
