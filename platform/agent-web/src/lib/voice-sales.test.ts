import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceModuleConfig: vi.fn(),
  isWorkspaceModuleEnabled: vi.fn(),
  authorizeCrmFromRequest: vi.fn(),
  verifyCookieRequestOrigin: vi.fn(),
  buildQualifiedConversion: vi.fn(),
  outboxCreateMany: vi.fn(),
  executeRaw: vi.fn(),
  flushCrmOutbox: vi.fn(),
  dealFindFirst: vi.fn(),
  dealFindUnique: vi.fn(),
  leadUpdate: vi.fn(),
  dealUpdate: vi.fn(),
  dealStageHistoryCreate: vi.fn(),
  crmTaskCreate: vi.fn(),
}));

vi.mock("@/lib/workspace-modules", () => ({
  DEFAULT_WORKSPACE_ID: "default",
  normalizeWorkspaceId: (v: string) => {
    const clean = (v || "").trim();
    if (!clean || !/^[a-zA-Z0-9_-]{1,64}$/.test(clean)) {
      throw new Error("Некорректный workspaceId");
    }
    return clean;
  },
  getWorkspaceModuleConfig: mocks.getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled: mocks.isWorkspaceModuleEnabled,
}));

vi.mock("@/lib/crm-auth", () => ({
  authorizeCrmFromRequest: mocks.authorizeCrmFromRequest,
}));

vi.mock("@/lib/sales-call-audit-service", () => ({
  verifyCookieRequestOrigin: mocks.verifyCookieRequestOrigin,
}));

vi.mock("@/lib/crm-service", () => ({
  buildQualifiedConversion: mocks.buildQualifiedConversion,
}));

vi.mock("@/lib/crm-integrations", () => ({
  flushCrmOutbox: mocks.flushCrmOutbox,
}));

vi.mock("@/lib/prisma", () => {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    deal: { findUnique: mocks.dealFindUnique, update: mocks.dealUpdate },
    dealStageHistory: { create: mocks.dealStageHistoryCreate },
    lead: { update: mocks.leadUpdate },
    crmOutbox: { createMany: mocks.outboxCreateMany },
    crmTask: { create: mocks.crmTaskCreate },
  };
  return {
    prisma: {
      ...tx,
      deal: { ...tx.deal, findFirst: mocks.dealFindFirst },
      $executeRaw: mocks.executeRaw,
      $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
    },
  };
});

import { POST as postVoiceCall } from "@/app/api/crm/voice-calls/route";
import { POST as postVoiceWebhook } from "@/app/api/webhooks/voice/[workspaceId]/route";
import {
  normalizePhoneToE164,
  validateVoiceBaseUrl,
  verifyVoiceSalesWebhookSignature,
} from "@/lib/integrations/voice-sales";

const origEnv = { ...process.env };
const origFetch = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  process.env = { ...origEnv };
  mocks.verifyCookieRequestOrigin.mockReturnValue({ ok: true });
  mocks.isWorkspaceModuleEnabled.mockResolvedValue(true);
  mocks.getWorkspaceModuleConfig.mockResolvedValue(null);
  mocks.buildQualifiedConversion.mockResolvedValue({ target: "cool_traffic_capi", eventType: "deal.capi_conversion" });
  mocks.executeRaw.mockResolvedValue(1);
  mocks.flushCrmOutbox.mockResolvedValue({ processed: 1 });
  mocks.dealUpdate.mockResolvedValue({ updatedAt: new Date(0) });
  mocks.dealStageHistoryCreate.mockResolvedValue({});
  mocks.crmTaskCreate.mockResolvedValue({});
});

afterEach(() => {
  process.env = { ...origEnv };
  global.fetch = origFetch;
});

function sign(secret: string, body: string): string {
  const hex = crypto.createHmac("sha256", secret).update(body, "utf8").digest("hex");
  return `sha256=${hex}`;
}

describe("voice-sales (mimora_voice)", () => {
  it("normalizePhoneToE164 и validateVoiceBaseUrl работают безопасно", () => {
    expect(normalizePhoneToE164("8 (701) 555-44-33")).toBe("+77015554433");
    expect(normalizePhoneToE164("+7 702 111 22 33")).toBe("+77021112233");
    expect(normalizePhoneToE164("7051234567")).toBe("+77051234567");
    expect(normalizePhoneToE164("abc")).toBeNull();

    expect(validateVoiceBaseUrl("https://voice.maydi.net/")).toBe("https://voice.maydi.net");
    expect(validateVoiceBaseUrl("http://voice.maydi.net")).toBe("");
    expect(validateVoiceBaseUrl("https://127.0.0.1:8090")).toBe("");
    expect(validateVoiceBaseUrl("https://10.0.0.5")).toBe("");
    expect(validateVoiceBaseUrl("https://100.64.0.1")).toBe("");
    expect(validateVoiceBaseUrl("https://[::ffff:127.0.0.1]")).toBe("");
    expect(validateVoiceBaseUrl("https://[fc00::1]")).toBe("");
    expect(validateVoiceBaseUrl("https://[fe80::1]")).toBe("");
  });

  it("verifyVoiceSalesWebhookSignature: валидная подпись, неверная подпись, пустой секрет", () => {
    const body = JSON.stringify({ event: "call.finished", call_id: "c1" });
    const reqOk = new Request("https://app.maydi.net/api/webhooks/voice/default", {
      method: "POST",
      headers: { "X-Signature": sign("sec_123", body) },
    });
    expect(verifyVoiceSalesWebhookSignature(body, "sec_123", reqOk)).toBe(true);
    expect(verifyVoiceSalesWebhookSignature(body, "wrong", reqOk)).toBe(false);
    expect(verifyVoiceSalesWebhookSignature(body, "", reqOk)).toBe(false);
  });

  it("POST /api/crm/voice-calls: CSRF, viewer, выключенный модуль и успешный запуск", async () => {
    const mkReq = (body: Record<string, unknown>) =>
      new Request("https://app.maydi.net/api/crm/voice-calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

    mocks.verifyCookieRequestOrigin.mockReturnValueOnce({ ok: false, status: 403, error: "CSRF" });
    expect((await postVoiceCall(mkReq({ dealId: "d1" }))).status).toBe(403);

    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "default", role: "viewer" },
    });
    expect((await postVoiceCall(mkReq({ dealId: "d1" }))).status).toBe(403);

    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "default", role: "manager" },
    });
    mocks.isWorkspaceModuleEnabled.mockResolvedValueOnce(false);
    expect((await postVoiceCall(mkReq({ dealId: "d1" }))).status).toBe(403);

    process.env.VOICE_SALES_URL = "https://voice.maydi.net";
    process.env.VOICE_SALES_API_KEY = "voice_api_secret";
    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "default", role: "admin" },
    });
    mocks.isWorkspaceModuleEnabled.mockResolvedValueOnce(true);
    mocks.dealFindFirst.mockResolvedValueOnce({
      id: "deal_1",
      workspaceId: "default",
      title: "Заявка с сайта",
      notes: null,
      lead: { name: "Айдар", phone: "8 (701) 123-45-67" },
    });

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("https://voice.maydi.net/calls/outbound");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer voice_api_secret");
      expect(headers["Idempotency-Key"]).toBeTruthy();
      const sent = JSON.parse(String(init?.body));
      expect(sent.phone_number).toBe("+77011234567");
      expect(sent.external_id).toBe("deal_1");
      expect(sent.lead_name).toBe("Айдар");
      return new Response(JSON.stringify({ call_id: "call_99", status: "queued" }), { status: 202 });
    });
    global.fetch = fetchMock as typeof fetch;

    const rOk = await postVoiceCall(
      mkReq({
        dealId: "deal_1",
        company: "maydi",
        reason: "Заявка на демо",
        product: "AI-продавец",
      })
    );
    expect(rOk.status).toBe(200);
    expect(await rOk.json()).toMatchObject({ ok: true, callId: "call_99", mode: "immediate" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);

    // Менеджер не может звонить по чужой сделке
    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "default", role: "manager", userId: "m1" },
    });
    mocks.dealFindFirst.mockResolvedValueOnce({ id: "deal_1", assignedToId: "m2", lead: { phone: "87011234567" } });
    expect((await postVoiceCall(mkReq({ dealId: "deal_1" }))).status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // По своей может
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ call_id: "own" }), { status: 202 })) as typeof fetch;
    mocks.authorizeCrmFromRequest.mockResolvedValueOnce({
      ok: true,
      actor: { workspaceId: "default", role: "manager", userId: "m1" },
    });
    mocks.dealFindFirst.mockResolvedValueOnce({ id: "deal_1", assignedToId: "m1", lead: { phone: "87011234567" } });
    expect((await postVoiceCall(mkReq({ dealId: "deal_1" }))).status).toBe(200);
  });

  it("очередь: «Без шаблона» не подставляет шаблон, а шаблон не перекрывается общими значениями", async () => {
    process.env.VOICE_SALES_URL = "https://voice.maydi.net";
    process.env.VOICE_SALES_API_KEY = "k";
    mocks.getWorkspaceModuleConfig.mockResolvedValue({ defaultTemplateId: "tpl", defaultProduct: "Общий", defaultVoice: "marin" });
    mocks.authorizeCrmFromRequest.mockResolvedValue({ ok: true, actor: { workspaceId: "default", role: "admin" } });
    mocks.dealFindFirst.mockResolvedValue({ id: "d1", title: "Заявка", lead: { name: "А", phone: "87011234567" } });
    let sent: Record<string, unknown> = {};
    global.fetch = vi.fn(async (_url, init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ id: "q1" }), { status: 201 });
    }) as typeof fetch;
    const queue = (extra: Record<string, unknown>) =>
      postVoiceCall(
        new Request("https://app.maydi.net/api/crm/voice-calls", {
          method: "POST",
          body: JSON.stringify({ dealId: "d1", mode: "queue", ...extra }),
        })
      );

    expect((await queue({ templateId: "" })).status).toBe(200);
    expect(sent).toMatchObject({ context: { product: "Общий" }, voice: "marin" });
    expect(sent.template_id).toBeUndefined();
    await queue({});
    expect(sent).toMatchObject({ template_id: "tpl", context: { reason: "Заявка: Заявка" } });
    expect(sent.voice).toBeUndefined();
    expect(sent.context).not.toHaveProperty("product");

    // Неверный ключ сервиса не должен выглядеть как выход из CRM
    vi.spyOn(console, "error").mockImplementation(() => {});
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ detail: "invalid API key" }), { status: 401 })) as typeof fetch;
    expect((await queue({})).status).toBe(502);
  });

  it("POST /api/webhooks/voice/[workspaceId]: 401 без подписи, hot→qualified+outbox+task и идемпотентность", async () => {
    process.env.VOICE_SALES_URL = "https://voice.maydi.net";
    process.env.VOICE_SALES_API_KEY = "k";
    process.env.VOICE_SALES_WEBHOOK_SECRET = "wh_sec";

    const payload = {
      event: "call.finished",
      call_id: "call_777",
      external_id: "deal_42",
      phone_number: "+77011234567",
      status: "completed",
      duration_sec: 95,
      recording_url: "https://voice.maydi.net/recordings/call_777.mp3",
      result: {
        qualification: {
          status: "hot",
          summary: "Клиент готов на демо завтра",
          objections: ["Цена"],
          budget_or_need: "От 300 000 ₸",
        },
        callback: {
          datetime_iso: "2026-12-30T11:00:00+05:00",
          note: "Показать демо",
        },
      },
      transcript: [
        { speaker: "agent", text: "Здравствуйте!" },
        { speaker: "client", text: "Да, интересно, давайте завтра в 11" },
      ],
    };
    const raw = JSON.stringify(payload);

    // Неверная подпись
    const rBad = await postVoiceWebhook(
      new Request("https://app.maydi.net/api/webhooks/voice/default", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Signature": "sha256=bad" },
        body: raw,
      }),
      { params: Promise.resolve({ workspaceId: "default" }) }
    );
    expect(rBad.status).toBe(401);

    // Валидная подпись → перевод в qualified, outbox, задача перезвона
    const deal = {
      id: "deal_42",
      workspaceId: "default",
      leadId: "lead_42",
      stage: "new",
      source: "whatsapp",
      notes: "",
      assignedToId: "mgr_1",
      adId: "ad_1",
      campaignId: "camp_1",
      ctwaClid: "ctwa_1",
      lead: { status: "NEW", phone: "+77011234567", platformUserId: "77011234567" },
    };
    mocks.dealFindFirst.mockResolvedValue(deal);
    mocks.dealFindUnique.mockResolvedValueOnce(deal);

    const rOk = await postVoiceWebhook(
      new Request("https://app.maydi.net/api/webhooks/voice/default", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Signature": sign("wh_sec", raw) },
        body: raw,
      }),
      { params: Promise.resolve({ workspaceId: "default" }) }
    );
    expect(rOk.status).toBe(200);
    expect(await rOk.json()).toMatchObject({
      ok: true,
      dealId: "deal_42",
      stageChangedTo: "qualified",
      taskCreated: true,
    });
    expect(mocks.dealUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "deal_42" },
        data: expect.objectContaining({
          stage: "qualified",
          notes: expect.stringMatching(/^\[AI-обзвон #call_777\][^]*Запись: https:\/\/voice\.maydi\.net\/recordings\/call_777\.mp3/),
        }),
      })
    );
    expect(mocks.dealStageHistoryCreate).toHaveBeenCalledTimes(1);
    expect(mocks.outboxCreateMany.mock.lastCall?.[0].data.map((row: { eventType: string }) => row.eventType)).toEqual([
      "deal.stage_changed",
      "deal.capi_conversion",
    ]);
    expect(mocks.leadUpdate).toHaveBeenCalledWith({ where: { id: "lead_42" }, data: { status: "QUALIFIED" } });
    expect(mocks.crmTaskCreate).toHaveBeenCalledTimes(1);

    // Повторный вызов с тем же call_id → duplicate
    mocks.dealFindUnique.mockResolvedValueOnce({ ...deal, stage: "qualified", notes: "[AI-обзвон #call_777]" });
    const rDup = await postVoiceWebhook(
      new Request("https://app.maydi.net/api/webhooks/voice/default", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Signature": sign("wh_sec", raw) },
        body: raw,
      }),
      { params: Promise.resolve({ workspaceId: "default" }) }
    );
    expect(await rDup.json()).toMatchObject({ ok: true, duplicate: true });
    expect(mocks.dealUpdate).toHaveBeenCalledTimes(1);

    // Другие события и тестовые звонки сделку не трогают; при сбое базы сервис получает 500 и повторит вебхук
    const send = async (extra: Record<string, unknown>) => {
      const body = JSON.stringify({ ...payload, ...extra });
      return postVoiceWebhook(
        new Request("https://app.maydi.net/api/webhooks/voice/default", {
          method: "POST",
          headers: { "X-Signature": sign("wh_sec", body) },
          body,
        }),
        { params: Promise.resolve({ workspaceId: "default" }) }
      );
    };
    expect(await (await send({ event: "call.started" })).json()).toMatchObject({ reason: "ignored_event" });
    expect(await (await send({ mode: "test" })).json()).toMatchObject({ reason: "ignored_test_mode" });
    expect(mocks.dealUpdate).toHaveBeenCalledTimes(1);
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.dealFindUnique.mockResolvedValueOnce(deal);
    mocks.dealUpdate.mockRejectedValueOnce(new Error("db_unavailable"));
    expect((await send({ call_id: "call_fail" })).status).toBe(500);
  });
});
