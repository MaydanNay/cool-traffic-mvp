import crypto from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  hydrateMock,
  getOrCreateSettingsMock,
  updateSettingsMock,
  applyCredsMock,
  ingestCrmLeadEventMock,
  autoQualifyCrmDealMock,
  sendEventToCoolTrafficMock,
  callSalesConsultantMock,
  claimDurableEventMock,
  isExternalUserInHumanModeMock,
  confirmAssistantDeliveryMock,
  abandonAssistantDeliveryMock,
  attachIgMidMock,
  resolveWaQuoteMock,
  fetchMetaGraphMock,
  authorizeAdminMock,
} = vi.hoisted(() => ({
  hydrateMock: vi.fn(async () => {}),
  getOrCreateSettingsMock: vi.fn(),
  updateSettingsMock: vi.fn(),
  applyCredsMock: vi.fn(),
  ingestCrmLeadEventMock: vi.fn(async () => ({ ok: true })),
  autoQualifyCrmDealMock: vi.fn(async () => ({ ok: true, updated: true, dealId: "d1", capiQueued: true })),
  sendEventToCoolTrafficMock: vi.fn(async () => ({ ok: true })),
  callSalesConsultantMock: vi.fn(),
  claimDurableEventMock: vi.fn(() => true),
  isExternalUserInHumanModeMock: vi.fn(async () => false),
  confirmAssistantDeliveryMock: vi.fn(async () => {}),
  abandonAssistantDeliveryMock: vi.fn(async () => {}),
  attachIgMidMock: vi.fn(async () => {}),
  resolveWaQuoteMock: vi.fn(async () => undefined),
  fetchMetaGraphMock: vi.fn(),
  authorizeAdminMock: vi.fn(() => ({ ok: true, actor: "admin" })),
}));

const pendingAfterCallbacks: Array<() => Promise<unknown> | unknown> = [];
const pendingFlushPromises: Array<Promise<unknown>> = [];

vi.mock("@/lib/meta-channel-creds", async () => {
  const actual = await vi.importActual<typeof import("@/lib/meta-channel-creds")>(
    "@/lib/meta-channel-creds"
  );
  return {
    ...actual,
    hydrateMetaChannelCreds: hydrateMock,
    applyMetaCredsFromSettings: (...args: Parameters<typeof actual.applyMetaCredsFromSettings>) => {
      applyCredsMock(...args);
      return actual.applyMetaCredsFromSettings(...args);
    },
  };
});

vi.mock("@/lib/agent-settings", () => ({
  getOrCreateAgentSettings: getOrCreateSettingsMock,
}));

vi.mock("@/lib/console-auth", () => ({
  authorizeConsole: authorizeAdminMock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    agentSettings: {
      update: updateSettingsMock,
      findUnique: vi.fn(async () => null),
    },
  },
}));

vi.mock("@/lib/inbound-delivery", () => ({
  afterInbound: (fn: () => Promise<unknown> | unknown) => {
    pendingAfterCallbacks.push(fn);
  },
  runInboundMessage: async (fn: () => Promise<unknown>) => fn(),
  withDurableWebhook: async (
    _channel: string,
    request: Request,
    handler: (req: Request) => Promise<Response>,
    opts?: { preVerify?: (rawBody: string, req: Request) => Promise<Response | null> }
  ) => {
    const rawBody = await request.text();
    const makeReplay = () =>
      new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: rawBody,
      });
    if (opts?.preVerify) {
      const early = await opts.preVerify(rawBody, makeReplay());
      if (early) return early;
    }
    return handler(makeReplay());
  },
}));

vi.mock("@/lib/inbound-queue", () => ({
  registerInboundFlushHandler: vi.fn(),
}));

vi.mock("@/lib/inbound-debounce", () => ({
  enqueueInboundDebounce: <T>(
    _key: string,
    item: T,
    flush: (items: T[]) => Promise<void>
  ) => {
    pendingFlushPromises.push(flush([item]));
  },
  normalizeInboundDebounceMs: () => ({ idleMs: 0, maxWaitMs: 0 }),
  withOutboundSerial: async (_key: string, fn: () => Promise<unknown>) => fn(),
}));

vi.mock("@/lib/inbound-store", () => ({
  claimDurableEvent: claimDurableEventMock,
  markOutboundSending: vi.fn(),
}));

vi.mock("@/lib/conversations", () => ({
  abandonAssistantDelivery: abandonAssistantDeliveryMock,
  confirmAssistantDelivery: confirmAssistantDeliveryMock,
  isExternalUserInHumanMode: isExternalUserInHumanModeMock,
}));

vi.mock("@/lib/instagram-reply", () => ({
  attachIgMidToLatestMessage: attachIgMidMock,
  resolveInstagramReplyQuote: vi.fn(async () => undefined),
}));

vi.mock("@/lib/whatsapp-reply", () => ({
  resolveWhatsAppReplyQuote: resolveWaQuoteMock,
}));

vi.mock("@/lib/crm-service", () => ({
  ingestCrmLeadEvent: ingestCrmLeadEventMock,
  autoQualifyCrmDealByChannel: autoQualifyCrmDealMock,
}));

vi.mock("@/lib/cool-traffic-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/cool-traffic-client")>(
    "@/lib/cool-traffic-client"
  );
  return {
    ...actual,
    sendEventToCoolTraffic: sendEventToCoolTrafficMock,
  };
});

vi.mock("@/lib/agent-client", () => ({
  callSalesConsultant: callSalesConsultantMock,
  transcribeAudioForAgent: vi.fn(async () => ({ ok: false, error: "skip" })),
}));

vi.mock("@/lib/integrations/meta/meta-graph-fetch", () => ({
  fetchMetaGraph: fetchMetaGraphMock,
  parseRetryAfterMs: vi.fn(() => 0),
}));

import { GET as waWebhookGet, POST as waWebhookPost } from "@/app/api/webhooks/whatsapp/route";
import { GET as igWebhookGet } from "@/app/api/webhooks/instagram/route";
import { POST as adminWaPost } from "@/app/api/admin/whatsapp/route";
import {
  generateWhatsAppVerifyToken,
  testWhatsAppConnection,
} from "@/lib/integrations/meta/whatsapp";
import { applyMetaCredsFromSettings } from "@/lib/meta-channel-creds";

describe("WhatsApp ready check, verify token & webhook flow", () => {
  beforeEach(() => {
    pendingAfterCallbacks.length = 0;
    pendingFlushPromises.length = 0;
    vi.clearAllMocks();
    applyMetaCredsFromSettings({});
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_ACCESS_TOKEN;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    delete process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    delete process.env.INSTAGRAM_VERIFY_TOKEN;
  });

  afterEach(() => {
    applyMetaCredsFromSettings({});
  });

  it("GET /api/webhooks/whatsapp и /instagram гидрируют креды и проверяют hub.verify_token", async () => {
    applyMetaCredsFromSettings({
      whatsappCreds: { verifyToken: "wa_tok_db_123" },
      instagramCreds: { verifyToken: "ig_tok_db_456" },
    });

    const waOk = await waWebhookGet(
      new Request(
        "https://agent.ai-pro-school.kz/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wa_tok_db_123&hub.challenge=chal_wa"
      )
    );
    expect(hydrateMock).toHaveBeenCalledTimes(1);
    expect(waOk.status).toBe(200);
    expect(await waOk.text()).toBe("chal_wa");

    const waBad = await waWebhookGet(
      new Request(
        "https://agent.ai-pro-school.kz/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=chal_wa"
      )
    );
    expect(waBad.status).toBe(403);
    expect(hydrateMock).toHaveBeenCalledWith(true);

    const igOk = await igWebhookGet(
      new Request(
        "https://agent.ai-pro-school.kz/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=ig_tok_db_456&hub.challenge=chal_ig"
      )
    );
    expect(igOk.status).toBe(200);
    expect(await igOk.text()).toBe("chal_ig");

    const igBad = await igWebhookGet(
      new Request(
        "https://agent.ai-pro-school.kz/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=chal_ig"
      )
    );
    expect(igBad.status).toBe(403);
  });

  it("generateWhatsAppVerifyToken создаёт уникальные токены с префиксом maydi_wa_", () => {
    const t1 = generateWhatsAppVerifyToken();
    const t2 = generateWhatsAppVerifyToken();
    expect(t1.startsWith("maydi_wa_")).toBe(true);
    expect(t1.length).toBeGreaterThanOrEqual(48);
    expect(t1).not.toBe(t2);
  });

  it("testWhatsAppConnection обрабатывает пустые креды, 200 OK и 401 без утечки токена", async () => {
    const emptyRes = await testWhatsAppConnection();
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.error).toContain("Access Token");
    }

    const secretToken = "EAAB_SUPER_SECRET_TOKEN_XYZ";
    applyMetaCredsFromSettings({
      whatsappCreds: {
        accessToken: secretToken,
        phoneNumberId: "1234567890",
        apiVersion: "v21.0",
      },
    });

    fetchMetaGraphMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          display_phone_number: "+7 701 000 00 00",
          verified_name: "maydi",
          quality_rating: "GREEN",
          status: "CONNECTED",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const okRes = await testWhatsAppConnection();
    expect(okRes).toEqual({
      ok: true,
      phoneNumberId: "1234567890",
      displayPhoneNumber: "+7 701 000 00 00",
      verifiedName: "maydi",
      qualityRating: "GREEN",
      status: "CONNECTED",
      apiVersion: "v21.0",
    });

    fetchMetaGraphMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 190,
            message: `Invalid OAuth access token ${secretToken}`,
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      )
    );

    const errRes = await testWhatsAppConnection();
    expect(errRes.ok).toBe(false);
    if (!errRes.ok) {
      expect(errRes.error).toContain("#190");
      expect(errRes.error).not.toContain(secretToken);
      expect(errRes.error).toContain("***");
    }

    // Нецифровой Phone Number ID должен отклоняться до сетевого вызова
    fetchMetaGraphMock.mockClear();
    applyMetaCredsFromSettings({
      whatsappCreds: {
        accessToken: secretToken,
        phoneNumberId: "https://evil.example/123",
        apiVersion: "v21.0",
      },
    });
    const badIdRes = await testWhatsAppConnection();
    expect(badIdRes.ok).toBe(false);
    if (!badIdRes.ok) {
      expect(badIdRes.error).toContain("цифры");
    }
    expect(fetchMetaGraphMock).not.toHaveBeenCalled();
  });

  it("POST /api/admin/whatsapp: защита авторизацией, генерация токена, тест и 400", async () => {
    authorizeAdminMock.mockReturnValueOnce({
      ok: false,
      status: 403,
      error: "Forbidden",
    } as never);
    const unauth = await adminWaPost(
      new Request("https://agent.ai-pro-school.kz/api/admin/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate_verify_token" }),
      })
    );
    expect(unauth.status).toBe(403);

    getOrCreateSettingsMock.mockResolvedValue({ whatsappCreds: {} });
    updateSettingsMock.mockImplementation(async ({ data }: { data: { whatsappCreds: Record<string, string> } }) => ({
      instagramCreds: {},
      whatsappCreds: data.whatsappCreds,
      telegramCreds: {},
      threadsCreds: {},
    }));
    const genRes = await adminWaPost(
      new Request("https://agent.ai-pro-school.kz/api/admin/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate_verify_token" }),
      })
    );
    expect(genRes.status).toBe(200);
    const genJson = await genRes.json();
    expect(genJson.ok).toBe(true);
    expect(genJson.verifyToken.startsWith("maydi_wa_")).toBe(true);
    expect(updateSettingsMock).toHaveBeenCalledTimes(1);

    applyMetaCredsFromSettings({
      whatsappCreds: {
        accessToken: "wa_tok_ok",
        phoneNumberId: "12345678901",
        apiVersion: "v21.0",
      },
    });
    fetchMetaGraphMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ verified_name: "maydi", status: "CONNECTED" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    const testRes = await adminWaPost(
      new Request("https://agent.ai-pro-school.kz/api/admin/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test" }),
      })
    );
    expect(testRes.status).toBe(200);
    const testJson = await testRes.json();
    expect(testJson.ok).toBe(true);
    expect(testJson.verifiedName).toBe("maydi");

    const badAction = await adminWaPost(
      new Request("https://agent.ai-pro-school.kz/api/admin/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unknown_op" }),
      })
    );
    expect(badAction.status).toBe(400);
  });

  it("POST /api/webhooks/whatsapp: подпись, ctwa_clid → CRM → Cool Traffic → AI-продавец → отправка", async () => {
    const appSecret = "wa_app_secret_test";
    applyMetaCredsFromSettings({
      whatsappCreds: {
        appSecret,
        accessToken: "wa_access_tok_test",
        phoneNumberId: "pn_999",
        businessAccountId: "waba_999",
        verifyToken: "wa_verify_tok_test",
        apiVersion: "v21.0",
      },
    });
    getOrCreateSettingsMock.mockResolvedValue({ whatsappEnabled: true });
    callSalesConsultantMock.mockResolvedValue({
      ok: true,
      reply: "Здравствуйте! Подберу тариф maydi под ваш бизнес.",
      conversationId: "conv_1",
      assistantMessageId: "msg_a1",
      qualified: true,
      qualificationReason: "Клиника в Алматы, запрос на AI-продавца",
    });
    fetchMetaGraphMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ messages: [{ id: "wamid.out.1" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const bodyObj = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba_999",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: "pn_999" },
                contacts: [{ wa_id: "77015556677", profile: { name: "Данияр" } }],
                messages: [
                  {
                    from: "77015556677",
                    id: "wamid.in.1",
                    timestamp: "1734700000",
                    type: "text",
                    text: { body: "Сколько стоит AI-продавец?" },
                    referral: {
                      source_type: "ad",
                      source_id: "120299887766",
                      ctwa_clid: "ctwa_live_clid_01",
                      headline: "AI-продавец за 1 день",
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const rawBody = JSON.stringify(bodyObj);

    // 1. Без подписи -> 403
    const unsignedRes = await waWebhookPost(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: rawBody,
      })
    );
    expect(unsignedRes.status).toBe(403);

    // 2. С валидной HMAC-SHA256 подписью -> 200 и полная цепочка
    const sig =
      "sha256=" +
      crypto.createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");

    const signedRes = await waWebhookPost(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hub-signature-256": sig,
        },
        body: rawBody,
      })
    );
    expect(signedRes.status).toBe(200);
    expect(pendingAfterCallbacks.length).toBeGreaterThanOrEqual(1);

    for (const cb of pendingAfterCallbacks) {
      await cb();
    }
    await Promise.all(pendingFlushPromises);

    expect(ingestCrmLeadEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "whatsapp",
        platformUserId: "77015556677",
        phone: "77015556677",
        name: "Данияр",
        adId: "120299887766",
        ctwaClid: "ctwa_live_clid_01",
      })
    );
    expect(sendEventToCoolTrafficMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "whatsapp",
        event_type: "inbound_message",
        platform_user_id: "77015556677",
        ad_id: "120299887766",
        ctwa_clid: "ctwa_live_clid_01",
      })
    );
    expect(callSalesConsultantMock).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "whatsapp",
        platformUserId: "77015556677",
        contactPhone: "77015556677",
        message: "Сколько стоит AI-продавец?",
      })
    );
    expect(fetchMetaGraphMock).toHaveBeenCalledTimes(1);
    const [graphUrl, graphInit] = fetchMetaGraphMock.mock.calls[0] as [string, RequestInit];
    expect(graphUrl).toBe("https://graph.facebook.com/v21.0/pn_999/messages");
    const sentPayload = JSON.parse(String(graphInit.body));
    expect(sentPayload.to).toBe("77015556677");
    expect(sentPayload.text.body).toBe(
      "Здравствуйте! Подберу тариф maydi под ваш бизнес."
    );
    expect(confirmAssistantDeliveryMock).toHaveBeenCalledWith("msg_a1");
    expect(autoQualifyCrmDealMock).toHaveBeenCalledWith({
      channel: "whatsapp",
      platformUserId: "77015556677",
      phone: "77015556677",
      reason: "Клиника в Алматы, запрос на AI-продавца",
    });
  });
});
