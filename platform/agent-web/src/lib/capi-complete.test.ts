import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceModuleConfig: vi.fn(),
  isWorkspaceModuleEnabled: vi.fn(),
  authorizeCrmFromRequest: vi.fn(),
  callCoolTrafficApi: vi.fn(),
  verifyCookieRequestOrigin: vi.fn(),
  ingestCrmLeadEvent: vi.fn(),
  sendEventToCoolTraffic: vi.fn(),
  getOrCreateAgentSettings: vi.fn(),
  enqueueInboundDebounce: vi.fn(),
  claimDurableEvent: vi.fn(),
  findLead: vi.fn(),
  agentConversation: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  after: vi.fn(),
  callSalesConsultant: vi.fn(),
  autoQualify: vi.fn(async () => ({})),
}));

vi.mock("@/lib/workspace-modules", () => ({
  DEFAULT_WORKSPACE_ID: "default",
  getWorkspaceModuleConfig: mocks.getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled: mocks.isWorkspaceModuleEnabled,
}));

vi.mock("@/lib/crm-auth", () => ({
  authorizeCrmFromRequest: mocks.authorizeCrmFromRequest,
}));

vi.mock("@/lib/cool-traffic-proxy", () => ({
  callCoolTrafficApi: mocks.callCoolTrafficApi,
}));

vi.mock("@/lib/sales-call-audit-service", () => ({
  verifyCookieRequestOrigin: mocks.verifyCookieRequestOrigin,
}));

vi.mock("@/lib/crm-service", () => ({
  autoQualifyCrmDealByChannel: mocks.autoQualify,
  ingestCrmLeadEvent: mocks.ingestCrmLeadEvent,
}));

vi.mock("@/lib/cool-traffic-client", () => ({
  buildDeterministicWaIgEventId: vi.fn(() => "wa:msg-test-1"),
  sendEventToCoolTraffic: mocks.sendEventToCoolTraffic,
}));

vi.mock("@/lib/agent-settings", () => ({
  getOrCreateAgentSettings: mocks.getOrCreateAgentSettings,
}));

vi.mock("@/lib/inbound-debounce", () => ({
  enqueueInboundDebounce: mocks.enqueueInboundDebounce,
  normalizeInboundDebounceMs: vi.fn(() => ({ idleMs: 0, maxWaitMs: 0 })),
  withOutboundSerial: vi.fn((_k: string, fn: () => unknown) => fn()),
}));

vi.mock("@/lib/inbound-store", () => ({
  claimDurableEvent: mocks.claimDurableEvent,
  markOutboundSending: vi.fn(),
}));

vi.mock("@/lib/inbound-delivery", () => ({
  afterInbound: vi.fn((fn: () => Promise<void>) => {
    void fn();
  }),
  runInboundMessage: vi.fn((fn: () => Promise<void>) => fn()),
  withDurableWebhook: vi.fn(
    async (_ch: string, req: Request, handler: (r: Request) => Promise<Response>) => handler(req)
  ),
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));

vi.mock("@/lib/inbound-queue", () => ({
  registerInboundFlushHandler: vi.fn(),
}));

vi.mock("@/lib/agent-client", () => ({
  callSalesConsultant: mocks.callSalesConsultant,
}));

vi.mock("@/lib/conversations", () => ({
  abandonAssistantDelivery: vi.fn(),
  confirmAssistantDelivery: vi.fn(),
  isExternalUserInHumanMode: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { lead: { findFirst: mocks.findLead }, agentConversation: mocks.agentConversation },
}));

import { PATCH as patchAnalyticsLead } from "@/app/api/analytics/leads/[id]/route";
import { POST as postAnalyticsLead } from "@/app/api/analytics/leads/route";
import { POST as postAnalyticsSync } from "@/app/api/analytics/sync/route";
import { POST as postWazzupWebhook } from "@/app/api/webhooks/wazzup/route";
import { fetchAmoDealPhone } from "@/lib/integrations/crm/amo-contact";
import { fetchBitrixDeal } from "@/lib/integrations/crm/bitrix24";
import { parseWazzupReferral } from "@/lib/integrations/meta/wazzup";

const origEnv = { ...process.env };
const origFetch = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  process.env = { ...origEnv };
  mocks.verifyCookieRequestOrigin.mockReturnValue({ ok: true });
  mocks.isWorkspaceModuleEnabled.mockResolvedValue(true);
  mocks.getWorkspaceModuleConfig.mockResolvedValue(null);
  mocks.claimDurableEvent.mockReturnValue(true);
  mocks.ingestCrmLeadEvent.mockResolvedValue({ duplicate: false, leadId: "l1", dealId: "d1" });
  mocks.agentConversation.findUnique.mockResolvedValue(null);
  mocks.agentConversation.updateMany.mockResolvedValue({ count: 1 });
  mocks.sendEventToCoolTraffic.mockResolvedValue({ ok: true });
  mocks.findLead.mockResolvedValue(null);
});

afterEach(() => {
  process.env = { ...origEnv };
  global.fetch = origFetch;
});

describe("capi-complete", () => {
  it("amo-contact: возвращает phone и ctwaClid из сделки/контакта", async () => {
    process.env.AMO_BASE_URL = "https://demo.amocrm.ru";
    process.env.AMO_LONG_LIVED_TOKEN = "tok_amo_test";

    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/leads/123")) {
        return new Response(
          JSON.stringify({
            custom_fields_values: [
              { field_code: "CTWA_CLID", values: [{ value: "ctwa_from_lead" }] },
            ],
            _embedded: { contacts: [{ id: 55, is_main: true }] },
          }),
          { status: 200 }
        );
      }
      if (url.includes("/contacts/55")) {
        return new Response(
          JSON.stringify({
            custom_fields_values: [
              { field_code: "PHONE", values: [{ value: "8 (701) 555-44-33" }] },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const res = await fetchAmoDealPhone("default", "123");
    expect(res).toEqual({
      ok: true,
      phone: "77015554433",
      ctwaClid: "ctwa_from_lead",
    });
  });

  it("bitrix24: читает ctwaClid (строка/массив) и использует CONTACT_IDS fallback", async () => {
    process.env.BITRIX24_WEBHOOK_URL = "https://portal.bitrix24.kz/rest/1/abc";

    global.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("crm.deal.get")) {
        return new Response(
          JSON.stringify({
            result: {
              STAGE_ID: "WON",
              CURRENCY_ID: "KZT",
              OPPORTUNITY: "150000",
              CONTACT_ID: "0",
              CONTACT_IDS: [77],
              UF_CRM_CTWA_CLID: ["ctwa_b24_arr"],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes("crm.contact.get")) {
        return new Response(
          JSON.stringify({
            result: {
              PHONE: [{ VALUE: "+77021112233" }],
            },
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const deal = await fetchBitrixDeal("default", "42");
    expect(deal).not.toBeNull();
    expect(deal?.phone).toBe("+77021112233");
    expect(deal?.ctwaClid).toBe("ctwa_b24_arr");
    expect(deal?.amount).toBe(150000);
  });

  it("POST /api/analytics/leads: viewer→403, модуль выкл→403, admin→200 с workspace_id", async () => {
    const mkReq = (body: Record<string, unknown>) =>
      new Request("https://app.maydi.net/api/analytics/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "ws_1", role: "viewer" },
    });
    const rViewer = await postAnalyticsLead(mkReq({ project_id: "p1", name: "Test" }));
    expect(rViewer.status).toBe(403);

    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "ws_1", role: "admin" },
    });
    mocks.isWorkspaceModuleEnabled.mockResolvedValueOnce(false);
    const rModOff = await postAnalyticsLead(mkReq({ project_id: "p1", name: "Test" }));
    expect(rModOff.status).toBe(403);

    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "ws_1", role: "admin" },
    });
    mocks.isWorkspaceModuleEnabled.mockResolvedValueOnce(true);
    mocks.callCoolTrafficApi.mockResolvedValueOnce({
      ok: true,
      data: { ok: true, lead: { id: 101 } },
    });
    const rOk = await postAnalyticsLead(
      mkReq({ project_id: "p1", name: "Айжан", phone: "+77001234567", stage: "qualified" })
    );
    expect(rOk.status).toBe(200);
    expect(mocks.callCoolTrafficApi).toHaveBeenCalledWith(
      "/analytics/leads?workspace_id=ws_1",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({ project_id: "p1", name: "Айжан", stage: "qualified" }),
      })
    );
  });

  it("parseWazzupReferral и POST /api/webhooks/wazzup прокидывают атрибуцию в cool-traffic-mvp", async () => {
    const parsed = parseWazzupReferral({
      referral: {
        ctwa_clid: "ctwa_wz_1",
        ad_id: "ad_99",
        campaign_id: "camp_12",
        headline: "Скидка 20%",
      },
    });
    expect(parsed?.ctwaClid).toBe("ctwa_wz_1");
    expect(parsed?.adId).toBe("ad_99");
    expect(parsed?.campaignId).toBe("camp_12");

    process.env.WAZZUP_API_KEY = "real_key_123456";
    process.env.WAZZUP_CHANNEL_ID = "ch_1";
    process.env.WAZZUP_WEBHOOK_SECRET = "sec_123456";
    mocks.getOrCreateAgentSettings.mockResolvedValue({
      wazzupEnabled: true,
      inboundIdleMs: 0,
      inboundMaxWaitMs: 0,
    });

    const req = new Request("https://app.maydi.net/api/webhooks/wazzup?secret=sec_123456", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          {
            messageId: "m1",
            channelId: "ch_1",
            chatType: "whatsapp",
            chatId: "77019998877",
            status: "inbound",
            type: "text",
            text: "Здравствуйте, хочу записаться",
            contact: { name: "Алия", phone: "+77019998877" },
            referral: { ctwa_clid: "ctwa_wz_1", ad_id: "ad_99", campaign_id: "camp_12" },
          },
        ],
      }),
    });

    const res = await postWazzupWebhook(req);
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(mocks.ingestCrmLeadEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "whatsapp",
        adId: "ad_99",
        campaignId: "camp_12",
        ctwaClid: "ctwa_wz_1",
      })
    );
    expect(mocks.sendEventToCoolTraffic).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "whatsapp",
        event_type: "inbound_message",
        platform_user_id: "77019998877",
        ad_id: "ad_99",
        campaign_id: "camp_12",
        ctwa_clid: "ctwa_wz_1",
      })
    );
  });

  it("CSRF: PATCH /api/analytics/leads/[id] и POST /api/analytics/sync отклоняют чужой Origin", async () => {
    mocks.verifyCookieRequestOrigin.mockReturnValueOnce({
      ok: false,
      status: 403,
      error: "Forbidden origin",
    });
    const rPatch = await patchAnalyticsLead(
      new Request("https://app.maydi.net/api/analytics/leads/1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: "qualified" }),
      }),
      { params: Promise.resolve({ id: "1" }) }
    );
    expect(rPatch.status).toBe(403);

    mocks.verifyCookieRequestOrigin.mockReturnValueOnce({
      ok: false,
      status: 403,
      error: "Forbidden origin",
    });
    const rSync = await postAnalyticsSync(
      new Request("https://app.maydi.net/api/analytics/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: "ws_1" }),
      })
    );
    expect(rSync.status).toBe(403);
  });

  it("POST /api/webhooks/wazzup: не шлёт telegram в cool-traffic-mvp и корректно шлёт instagram", async () => {
    process.env.WAZZUP_API_KEY = "real_key_123456";
    process.env.WAZZUP_CHANNEL_ID = "ch_1";
    process.env.WAZZUP_WEBHOOK_SECRET = "sec_123456";
    mocks.getOrCreateAgentSettings.mockResolvedValue({
      wazzupEnabled: true,
      inboundIdleMs: 0,
      inboundMaxWaitMs: 0,
    });

    const tgReq = new Request("https://app.maydi.net/api/webhooks/wazzup?secret=sec_123456", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          {
            messageId: "m_tg_1",
            channelId: "ch_1",
            chatType: "telegram",
            chatId: "tg_user_1",
            status: "inbound",
            type: "text",
            text: "Привет из Telegram",
          },
        ],
      }),
    });
    expect((await postWazzupWebhook(tgReq)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.sendEventToCoolTraffic).not.toHaveBeenCalled();
    // Без канала каждое сообщение создавало бы новую заявку, а квалификация её не находила
    expect(mocks.ingestCrmLeadEvent).toHaveBeenCalledWith(
      expect.objectContaining({ source: "web", channel: "wazzup", platformUserId: "tg_user_1" })
    );
    expect(mocks.enqueueInboundDebounce.mock.lastCall?.[1]).toMatchObject({ leadSource: "wazzup" });

    const igReq = new Request("https://app.maydi.net/api/webhooks/wazzup?secret=sec_123456", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [
          {
            messageId: "m_ig_1",
            channelId: "ch_1",
            chatType: "instagram",
            chatId: "ig_user_1",
            status: "inbound",
            type: "text",
            text: "Привет из Instagram",
          },
        ],
      }),
    });
    expect((await postWazzupWebhook(igReq)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.sendEventToCoolTraffic).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "instagram",
        platform_user_id: "ig_user_1",
      })
    );
  });

  it("Wazzup: ответ клиенту не ждёт аналитику, прежний чат Instagram не раздваивается", async () => {
    process.env.WAZZUP_API_KEY = "real_key_123456";
    process.env.WAZZUP_CHANNEL_ID = "ch_1";
    process.env.WAZZUP_WEBHOOK_SECRET = "sec_123456";
    mocks.getOrCreateAgentSettings.mockResolvedValue({ wazzupEnabled: true, inboundIdleMs: 0, inboundMaxWaitMs: 0 });
    // Аналитика зависла и не отвечает
    mocks.sendEventToCoolTraffic.mockReturnValue(new Promise(() => {}));
    const receive = async (messageId: string) => {
      mocks.enqueueInboundDebounce.mockClear();
      await postWazzupWebhook(
        new Request("https://app.example/api/webhooks/wazzup?secret=sec_123456", {
          method: "POST",
          body: JSON.stringify({
            messages: [
              { messageId, channelId: "ch_1", chatType: "instagram", chatId: "aruzhan", status: "inbound", type: "text", text: "Привет" },
            ],
          }),
        })
      );
      await vi.waitFor(() => expect(mocks.enqueueInboundDebounce).toHaveBeenCalledTimes(1));
      return [mocks.ingestCrmLeadEvent, mocks.sendEventToCoolTraffic].map((fn) => fn.mock.lastCall?.[0].source);
    };

    expect(await receive("ig1")).toEqual(["instagram", "instagram"]);
    mocks.findLead.mockResolvedValue({ id: "old" });
    expect(await receive("ig2")).toEqual(["whatsapp", "whatsapp"]);
    mocks.findLead.mockRejectedValue(new Error("db"));
    let delivered = () => {};
    mocks.sendEventToCoolTraffic.mockReturnValue(new Promise<void>((resolve) => (delivered = resolve)));
    expect(await receive("ig3")).toEqual(["instagram", "instagram"]);

    // Отдельная фоновая задача ждёт отправку, иначе перезапуск сервера её оборвал бы
    let finished = false;
    await vi.waitFor(() => expect(mocks.after).toHaveBeenCalledTimes(3));
    const task = mocks.after.mock.lastCall?.[0]().then(() => (finished = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(finished).toBe(false);
    delivered();
    await task;
    expect(finished).toBe(true);
  });

  it("Wazzup: чат ведёт одну заявку, её номер получают агент и диалог", async () => {
    process.env.WAZZUP_API_KEY = "real_key_123456";
    process.env.WAZZUP_CHANNEL_ID = "ch_1";
    process.env.WAZZUP_WEBHOOK_SECRET = "sec_123456";
    mocks.getOrCreateAgentSettings.mockResolvedValue({ wazzupEnabled: true, inboundIdleMs: 0, inboundMaxWaitMs: 0 });
    mocks.callSalesConsultant.mockResolvedValue({ ok: true, qualified: true, silent: true });
    mocks.enqueueInboundDebounce.mockImplementation((_key, item, flush) => flush([item]));
    const send = async (chatId: string, messageId: string) => {
      mocks.autoQualify.mockClear();
      await postWazzupWebhook(
        new Request("https://app.example/api/webhooks/wazzup?secret=sec_123456", {
          method: "POST",
          body: JSON.stringify({
            messages: [{ messageId, channelId: "ch_1", chatType: "telegram", chatId, status: "inbound", type: "text", text: "Беру" }],
          }),
        })
      );
      await vi.waitFor(() => expect(mocks.autoQualify).toHaveBeenCalledTimes(1));
      return mocks.ingestCrmLeadEvent.mock.lastCall?.[0].leadId;
    };

    expect(await send("tg_mem", "one1")).toBeUndefined();
    expect(mocks.callSalesConsultant.mock.lastCall?.[0]).toMatchObject({ leadId: "l1" });
    expect(mocks.autoQualify.mock.lastCall?.[0]).toMatchObject({ leadId: "l1" });
    expect(mocks.agentConversation.updateMany.mock.lastCall?.[0].data.platformMeta).toMatchObject({ leadId: "l1" });
    expect(await send("tg_mem", "one2")).toBe("l1");
    // После перезапуска сервера номер заявки берётся из диалога, даже если CRM не ответила
    mocks.agentConversation.findUnique.mockResolvedValue({ id: "c9", platformMeta: { leadId: "l9" } });
    mocks.ingestCrmLeadEvent.mockRejectedValueOnce(new Error("db")).mockRejectedValueOnce(new Error("db"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await send("tg_db", "one3")).toBe("l9");
    expect(mocks.callSalesConsultant.mock.lastCall?.[0]).toMatchObject({ leadId: "l9" });
    // Одновременное сообщение: первая попытка проиграла гонку, повтор нашёл новую заявку
    mocks.ingestCrmLeadEvent.mockRejectedValueOnce(new Error("P2002")).mockResolvedValueOnce({ duplicate: false, leadId: "l10", dealId: "d10" });
    await send("tg_db", "one4");
    expect(mocks.callSalesConsultant.mock.lastCall?.[0]).toMatchObject({ leadId: "l10" });
  });

  it("Wazzup: квалификация ищет заявку под тем каналом, под которым она записана", async () => {
    process.env.WAZZUP_API_KEY = "real_key_123456";
    process.env.WAZZUP_CHANNEL_ID = "ch_1";
    process.env.WAZZUP_WEBHOOK_SECRET = "sec_123456";
    mocks.getOrCreateAgentSettings.mockResolvedValue({ wazzupEnabled: true, inboundIdleMs: 0, inboundMaxWaitMs: 0 });
    mocks.callSalesConsultant.mockResolvedValue({ ok: true, qualified: true, silent: true });
    mocks.enqueueInboundDebounce.mockImplementation((_key, item, flush) => flush([item]));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const qualify = async (chatType: string, messageId: string) => {
      mocks.autoQualify.mockClear();
      await postWazzupWebhook(
        new Request("https://app.example/api/webhooks/wazzup?secret=sec_123456", {
          method: "POST",
          body: JSON.stringify({
            messages: [{ messageId, channelId: "ch_1", chatType, chatId: "aruzhan", status: "inbound", type: "text", text: "Беру" }],
          }),
        })
      );
      await vi.waitFor(() => expect(mocks.autoQualify).toHaveBeenCalledTimes(1));
      return mocks.autoQualify.mock.lastCall;
    };

    expect(await qualify("instagram", "q1")).toMatchObject([{ channel: "instagram", platformUserId: "aruzhan" }]);
    expect(await qualify("whatsapp", "q2")).toMatchObject([{ channel: "whatsapp" }]);
    // Статус заявки сменили, пока клиенту отвечали: канал остаётся тем, под которым она записана
    mocks.findLead.mockResolvedValueOnce({ id: "old" });
    expect(await qualify("instagram", "q3")).toMatchObject([{ channel: "whatsapp" }]);
    // Сообщение из очереди, сохранённой до обновления
    mocks.enqueueInboundDebounce.mockImplementation((_key, item, flush) => flush([{ ...item, leadSource: undefined }]));
    mocks.findLead.mockResolvedValue({ id: "old" });
    expect(await qualify("instagram", "q4")).toMatchObject([{ channel: "whatsapp" }]);
    mocks.enqueueInboundDebounce.mockReset();
    vi.mocked(console.error).mockRestore();
  });
});
