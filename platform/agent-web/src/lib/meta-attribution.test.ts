import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDeterministicWaIgEventId,
  getCoolTrafficConfig,
  sendEventToCoolTraffic,
} from "./cool-traffic-client";
import { withDurableWebhook } from "./inbound-delivery";
import { prisma } from "./prisma";
import {
  extractInboundInstagramReferrals,
  extractInboundInstagramTexts,
} from "./instagram";
import { fetchMetaGraph, parseRetryAfterMs } from "@/lib/integrations/meta/meta-graph-fetch";
import { extractInboundWhatsAppTexts } from "./whatsapp";

describe("Meta referral extraction", () => {
  it("извлекает message.referral (ctwa_clid, source_id, headline) в WhatsApp", () => {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba-1",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: "pn-1" },
                contacts: [{ wa_id: "77011234567", profile: { name: "Алия" } }],
                messages: [
                  {
                    from: "77011234567",
                    id: "wamid.123",
                    timestamp: "1734700000",
                    type: "text",
                    text: { body: "Хочу узнать цену" },
                    referral: {
                      source_url: "https://fb.me/ad1",
                      source_id: "1202000000001",
                      source_type: "ad",
                      headline: "Скидка 20%",
                      ctwa_clid: "ctwa_abc_999",
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };

    const events = extractInboundWhatsAppTexts(payload);
    expect(events).toHaveLength(1);
    expect(events[0].messageId).toBe("wamid.123");
    expect(events[0].timestamp).toBe("1734700000");
    expect(events[0].referral).toEqual({
      ctwaClid: "ctwa_abc_999",
      adId: "1202000000001",
      campaignId: undefined,
      sourceId: "1202000000001",
      sourceType: "ad",
      sourceUrl: "https://fb.me/ad1",
      headline: "Скидка 20%",
      rawReferral: payload.entry[0].changes[0].value.messages[0].referral,
    });
  });

  it("извлекает event.referral и postback.referral в Instagram", () => {
    const payload = {
      object: "instagram",
      entry: [
        {
          messaging: [
            {
              sender: { id: "ig_user_1" },
              recipient: { id: "ig_page_1" },
              timestamp: 1734700100000,
              referral: {
                ref: "promo_ig",
                source: "ADS",
                type: "OPEN_THREAD",
                ads_context_data: {
                  ad_id: "99887766",
                  ad_title: "Осенний курс",
                },
              },
              message: {
                mid: "mid.ig.1",
                text: "Здравствуйте!",
              },
            },
            {
              sender: { id: "ig_user_2" },
              recipient: { id: "ig_page_1" },
              timestamp: 1734700200000,
              postback: {
                title: "Начать",
                referral: {
                  ad_id: "55443322",
                  ctwa_clid: "ig_ctwa_77",
                },
              },
            },
          ],
        },
      ],
    };

    const msgs = extractInboundInstagramTexts(payload);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].referral?.adId).toBe("99887766");
    expect(msgs[0].referral?.ref).toBe("promo_ig");
    expect(msgs[0].timestamp).toBe(1734700100000);

    const refsOnly = extractInboundInstagramReferrals(payload);
    expect(refsOnly).toHaveLength(1);
    expect(refsOnly[0].senderId).toBe("ig_user_2");
    expect(refsOnly[0].referral.adId).toBe("55443322");
    expect(refsOnly[0].referral.ctwaClid).toBe("ig_ctwa_77");
  });
});

describe("fetchMetaGraph retries & Retry-After", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("повторяет запрос при 429 с учётом Retry-After и при 500", async () => {
    expect(parseRetryAfterMs("2")).toBe(2000);
    const sleeps: number[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("rate limit", { status: 429, headers: { "retry-after": "1" } })
      )
      .mockResolvedValueOnce(new Response("server err", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    vi.stubGlobal("fetch", fetchMock);

    const res = await fetchMetaGraph("https://graph.facebook.com/v21.0/test", {
      maxAttempts: 3,
      backoffBaseMs: 100,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps[0]).toBe(1000);
    expect(sleeps[1]).toBeGreaterThanOrEqual(200);
  });
});

describe("cool-traffic-client", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("отправляет событие с X-API-Key и ретраит 503", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEventToCoolTraffic(
      {
        event_id: "wa:wamid.1",
        source: "whatsapp",
        event_type: "inbound_message",
        platform_user_id: "77011234567",
        phone: "77011234567",
        ad_id: "ad_1",
        ctwa_clid: "ctwa_1",
        timestamp: "2026-12-21T00:00:00.000Z",
      },
      {
        maxAttempts: 2,
        backoffBaseMs: 10,
        sleepFn: async () => {},
        config: {
          enabled: true,
          baseUrl: "http://cool-traffic:8000",
          projectId: "proj1",
          apiKey: "secret-key",
        },
      }
    );

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://cool-traffic:8000/webhooks/wa-ig/proj1");
    expect((init.headers as Record<string, string>)["X-API-Key"]).toBe("secret-key");
  });

  it("формирует детерминированный event_id без messageId и пропускает отправку при выключенном мосте", async () => {
    const id1 = buildDeterministicWaIgEventId({
      source: "instagram",
      platformUserId: "ig_u1",
      timestamp: 1734700000,
      text: "Привет",
      rawReferral: { ad_id: "123" },
    });
    const id2 = buildDeterministicWaIgEventId({
      source: "instagram",
      platformUserId: "ig_u1",
      timestamp: 1734700000,
      text: "Привет",
      rawReferral: { ad_id: "123" },
    });
    expect(id1).toBe(id2);
    expect(id1.startsWith("ig:msg:")).toBe(true);

    const prevUrl = process.env.COOL_TRAFFIC_URL;
    const prevEnabled = process.env.COOL_TRAFFIC_ENABLED;
    process.env.COOL_TRAFFIC_URL = "http://cool-traffic:8000";
    process.env.COOL_TRAFFIC_ENABLED = "false";

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue(null);

    try {
      expect(getCoolTrafficConfig().enabled).toBe(false);
      const res = await sendEventToCoolTraffic({
        event_id: id1,
        source: "instagram",
        event_type: "inbound_message",
        platform_user_id: "ig_u1",
        timestamp: "2026-12-21T00:00:00.000Z",
      });
      expect(res).toEqual({ ok: true, skipped: true });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      if (prevUrl === undefined) delete process.env.COOL_TRAFFIC_URL;
      else process.env.COOL_TRAFFIC_URL = prevUrl;
      if (prevEnabled === undefined) delete process.env.COOL_TRAFFIC_ENABLED;
      else process.env.COOL_TRAFFIC_ENABLED = prevEnabled;
    }
  });
});

describe("withDurableWebhook preVerify", () => {
  it("не сохраняет payload на диск, если preVerify вернул 403", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inbound-preverify-"));
    const prevDir = process.env.INBOUND_STATE_DIR;
    process.env.INBOUND_STATE_DIR = tmpDir;

    try {
      const req = new Request("http://localhost/api/webhooks/whatsapp", {
        method: "POST",
        body: JSON.stringify({ test: true }),
      });

      const res = await withDurableWebhook(
        "whatsapp",
        req,
        async () => NextResponse.json({ ok: true }),
        {
          preVerify: () => NextResponse.json({ error: "Invalid signature" }, { status: 403 }),
        }
      );

      expect(res.status).toBe(403);
      const deliveriesDir = path.join(tmpDir, "deliveries");
      expect(fs.existsSync(deliveriesDir)).toBe(false);
    } finally {
      if (prevDir === undefined) {
        delete process.env.INBOUND_STATE_DIR;
      } else {
        process.env.INBOUND_STATE_DIR = prevDir;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
