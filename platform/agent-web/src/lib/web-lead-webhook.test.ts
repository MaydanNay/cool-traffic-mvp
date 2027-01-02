import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as GET_INTEGRATIONS,
  PATCH as PATCH_INTEGRATIONS,
} from "@/app/api/crm/integrations/route";
import { POST as POST_WEB_LEAD } from "@/app/api/webhooks/leads/[workspaceId]/route";
import * as crmService from "./crm-service";
import { prisma } from "./prisma";
import { parseWebLeadPayload, renderGreetingMessage } from "./web-lead-webhook";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("Заявки с сайтов (web_lead_webhook) и Центр интеграций", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of [
      "WEB_LEAD_WEBHOOK_SECRET",
      "CRM_SERVICE_TOKEN",
      "WAZZUP_API_KEY",
      "WAZZUP_CHANNEL_ID",
      "WAZZUP_WEBHOOK_SECRET",
      "WHATSAPP_ACCESS_TOKEN",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_APP_SECRET",
      "WHATSAPP_VERIFY_TOKEN",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.WEB_LEAD_WEBHOOK_SECRET = "super-web-lead-secret";
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
    process.env.WAZZUP_API_KEY = "wz-key";
    process.env.WAZZUP_CHANNEL_ID = "wz-ch-1";
    process.env.WAZZUP_WEBHOOK_SECRET = "wz-secret";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("parseWebLeadPayload корректно разбирает Tilda, ping test=test и JSON с атрибуцией", () => {
    expect(parseWebLeadPayload("ws1", { test: "test" }).isTestPing).toBe(true);

    const tilda = parseWebLeadPayload("ws1", {
      Name: "Айжан",
      Phone: "+7 (700) 123-45-67",
      Email: "aizhan@test.kz",
      formname: "Запись на аудит",
      utm_campaign: "camp_1",
      utm_source: "instagram",
      tranid: "12345:678",
    });
    expect(tilda.isTestPing).toBe(false);
    expect(tilda.eventId).toBe("web:ws1:12345:678");
    expect(tilda.name).toBe("Айжан");
    expect(tilda.phone).toBe("+7 (700) 123-45-67");
    expect(tilda.email).toBe("aizhan@test.kz");
    expect(tilda.title).toBe("Запись на аудит");
    expect(tilda.campaignId).toBe("camp_1");
    expect(tilda.notes).toContain("utm_source: instagram");

    const now = new Date("2026-12-24T18:05:10Z");
    const a = parseWebLeadPayload("ws1", { name: "Иван", phone: "87001112233" }, now);
    const b = parseWebLeadPayload("ws1", { name: "Иван", phone: "87001112233" }, now);
    expect(a.eventId).toBe(b.eventId);

    expect(
      renderGreetingMessage("Здравствуйте{namePart}! Заявка{formPart}.", {
        name: "Айжан",
        title: "Консультация",
      })
    ).toBe("Здравствуйте, Айжан! Заявка (Консультация).");
  });

  it("POST /api/webhooks/leads/[workspaceId]: fail-closed, Tilda test=test и авто-приветствие", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      workspaceId: "tenant_a",
      moduleKey: "web_lead_webhook",
      enabled: true,
      config: { autoGreetWhatsApp: true, preferredChannel: "wazzup" },
    } as never);

    // 1. Нет секрета -> 503
    delete process.env.WEB_LEAD_WEBHOOK_SECRET;
    const r503 = await POST_WEB_LEAD(
      new Request("http://localhost/api/webhooks/leads/tenant_a", {
        method: "POST",
        body: "{}",
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(r503.status).toBe(503);

    // 2. Неверный токен -> 401
    process.env.WEB_LEAD_WEBHOOK_SECRET = "super-web-lead-secret";
    const r401 = await POST_WEB_LEAD(
      new Request("http://localhost/api/webhooks/leads/tenant_a?token=bad", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(r401.status).toBe(401);

    // 3. Tilda ping test=test -> 200 без создания лида
    const ingestSpy = vi
      .spyOn(crmService, "ingestCrmLeadEvent")
      .mockResolvedValue({ duplicate: false, leadId: "lead-1", dealId: "deal-1" });
    const rPing = await POST_WEB_LEAD(
      new Request(
        "http://localhost/api/webhooks/leads/tenant_a?token=super-web-lead-secret",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "test=test",
        }
      ),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rPing.status).toBe(200);
    expect(await rPing.json()).toEqual({ ok: true, testPing: true });
    expect(ingestSpy).not.toHaveBeenCalled();

    // 4. Валидная заявка form-urlencoded -> создаёт лид и шлёт приветствие в Wazzup
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([] as never);

    const rLead = await POST_WEB_LEAD(
      new Request("http://localhost/api/webhooks/leads/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Webhook-Secret": "super-web-lead-secret",
        },
        body: "Name=%D0%90%D0%B9%D0%B6%D0%B0%D0%BD&Phone=87001234567&tranid=t-1&formname=Site",
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rLead.status).toBe(200);
    const jsonLead = (await rLead.json()) as {
      ok: boolean;
      dealId: string;
      autoGreet: { attempted: boolean; sent: boolean; channel?: string };
    };
    expect(jsonLead.ok).toBe(true);
    expect(jsonLead.dealId).toBe("deal-1");
    expect(jsonLead.autoGreet.sent).toBe(true);
    expect(jsonLead.autoGreet.channel).toBe("wazzup");
    expect(ingestSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 5. Дубликат -> не шлёт повторное приветствие
    ingestSpy.mockResolvedValueOnce({ duplicate: true, leadId: "lead-1", dealId: "deal-1" });
    const rDup = await POST_WEB_LEAD(
      new Request("http://localhost/api/webhooks/leads/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Webhook-Secret": "super-web-lead-secret",
        },
        body: "Name=%D0%90%D0%B9%D0%B6%D0%B0%D0%BD&Phone=87001234567&tranid=t-1",
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rDup.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // 6. Ошибка Wazzup не роняет приём заявки (возвращает 200)
    ingestSpy.mockResolvedValueOnce({ duplicate: false, leadId: "lead-2", dealId: "deal-2" });
    fetchSpy.mockResolvedValueOnce(new Response("err", { status: 500 }));
    const rFailGreet = await POST_WEB_LEAD(
      new Request("http://localhost/api/webhooks/leads/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Webhook-Secret": "super-web-lead-secret",
        },
        body: JSON.stringify({ name: "Алия", phone: "+77019998877", tranid: "t-2" }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rFailGreet.status).toBe(200);
    const jsonFailGreet = (await rFailGreet.json()) as {
      autoGreet: { attempted: boolean; sent: boolean };
    };
    expect(jsonFailGreet.autoGreet.attempted).toBe(true);
    expect(jsonFailGreet.autoGreet.sent).toBe(false);
  });

  it("GET/PATCH /api/crm/integrations: RBAC, изоляция workspaceId и отсутствие утечки секретов", async () => {
    // manager -> 403
    const rMgr = await GET_INTEGRATIONS(
      new Request("http://localhost/api/crm/integrations?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "manager",
        },
      })
    );
    expect(rMgr.status).toBe(403);

    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.crmOutbox, "count").mockResolvedValue(0);

    // admin -> 200, без утечки секрета
    const rAdmin = await GET_INTEGRATIONS(
      new Request("http://localhost/api/crm/integrations?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rAdmin.status).toBe(200);
    const bodyText = await rAdmin.text();
    expect(bodyText).not.toContain("super-web-lead-secret");
    expect(bodyText).not.toContain("wz-key");

    // PATCH сохраняет настройки в рамках workspaceId
    const upsertSpy = vi.spyOn(prisma.workspaceModule, "upsert").mockResolvedValue({
      workspaceId: "tenant_a",
      moduleKey: "web_lead_webhook",
      enabled: true,
      config: { autoGreetWhatsApp: true, preferredChannel: "auto" },
      updatedAt: new Date("2026-12-24T18:00:00Z"),
    } as never);

    const rPatch = await PATCH_INTEGRATIONS(
      new Request("http://localhost/api/crm/integrations", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({
          workspaceId: "tenant_a",
          moduleKey: "web_lead_webhook",
          enabled: true,
          autoGreetWhatsApp: true,
          preferredChannel: "auto",
        }),
      })
    );
    expect(rPatch.status).toBe(200);
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId_moduleKey: {
            workspaceId: "tenant_a",
            moduleKey: "web_lead_webhook",
          },
        },
      })
    );
  });

  it("multi-tenant fail-closed: заданный secretEnvRef не откатывается к глобальному WEB_LEAD_WEBHOOK_SECRET", async () => {
    delete process.env.WEB_LEAD_SECRET_TENANT_B;
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      workspaceId: "tenant_b",
      moduleKey: "web_lead_webhook",
      enabled: true,
      config: { secretEnvRef: "WEB_LEAD_SECRET_TENANT_B" },
    } as never);

    const res = await POST_WEB_LEAD(
      new Request("http://localhost/api/webhooks/leads/tenant_b?token=super-web-lead-secret", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Тест", phone: "+77001234567" }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_b" }) }
    );
    expect(res.status).toBe(503);
  });
});
