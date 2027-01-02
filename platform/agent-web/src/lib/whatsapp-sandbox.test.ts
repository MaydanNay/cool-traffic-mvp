import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { authorizeAdminMock, callSalesConsultantMock } = vi.hoisted(() => ({
  authorizeAdminMock: vi.fn(() => ({ ok: true, actor: "admin" })),
  callSalesConsultantMock: vi.fn(),
}));

vi.mock("@/lib/console-auth", () => ({
  authorizeConsole: authorizeAdminMock,
}));

vi.mock("@/lib/agent-client", () => ({
  callSalesConsultant: callSalesConsultantMock,
}));

import { POST as consultantChatPost } from "@/app/api/admin/consultant-chat/route";
import {
  buildWhatsAppSandboxTrace,
  hashPhoneSha256,
  SANDBOX_AD_PRESETS,
} from "@/lib/whatsapp-sandbox";

describe("Песочница WhatsApp + Meta CAPI (dry-run)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hashPhoneSha256 нормализует 8... в 7... и совпадает с node:crypto SHA-256", () => {
    const h1 = hashPhoneSha256("8 (701) 555-12-34");
    const h2 = hashPhoneSha256("+7 701 555 12 34");
    const expected = createHash("sha256").update("77015551234", "utf8").digest("hex");
    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).toBe(expected);

    const h3 = hashPhoneSha256("77051234567");
    expect(h3).toBe(createHash("sha256").update("77051234567", "utf8").digest("hex"));
    expect(hashPhoneSha256("")).toBe("");
  });

  it("buildWhatsAppSandboxTrace корректно проходит цепочку in_progress -> qualified -> deduplicated", () => {
    const preset = SANDBOX_AD_PRESETS[0];

    // Шаг 1: без квалификации
    const t1 = buildWhatsAppSandboxTrace({
      testUserId: "91234567890",
      phone: preset.phone,
      adId: preset.adId,
      campaignId: preset.campaignId,
      ctwaClid: preset.ctwaClid,
      adHeadline: preset.adHeadline,
      previousStage: "new",
      qualified: false,
    });
    expect(t1.dryRun).toBe(true);
    expect(t1.deal.stage).toBe("in_progress");
    expect(t1.deal.transitioned).toBe(true);
    expect(t1.capi.ready).toBe(false);
    expect(t1.capi.payload).toBeNull();

    // Шаг 2: AI квалифицировал лида
    const t2 = buildWhatsAppSandboxTrace({
      testUserId: "91234567890",
      phone: preset.phone,
      adId: preset.adId,
      campaignId: preset.campaignId,
      ctwaClid: preset.ctwaClid,
      adHeadline: preset.adHeadline,
      previousStage: "in_progress",
      qualified: true,
      qualificationReason: "Клиника в Алматы, хочет демо",
    });
    expect(t2.deal.stage).toBe("qualified");
    expect(t2.deal.changedBy).toBe("ai_sales_agent");
    expect(t2.capi.ready).toBe(true);
    expect(t2.capi.deduplicated).toBe(false);
    expect(t2.capi.eventId).toBe("deal:sandbox_91234567890:stage:qualified");
    const dataArr = (t2.capi.payload as { data: Array<Record<string, unknown>> }).data;
    expect(dataArr[0].event_name).toBe("Lead");
    expect(dataArr[0].action_source).toBe("system_generated");
    expect((dataArr[0].user_data as { ctwa_clid?: string }).ctwa_clid).toBe(
      preset.ctwaClid
    );
    expect((dataArr[0].custom_data as { lead_event_source?: string }).lead_event_source).toBe(
      "maydi CRM"
    );

    // Шаг 3: повторное сообщение после квалификации -> дедупликация
    const t3 = buildWhatsAppSandboxTrace({
      testUserId: "91234567890",
      phone: preset.phone,
      adId: preset.adId,
      ctwaClid: preset.ctwaClid,
      previousStage: "qualified",
      alreadyQualified: true,
      qualified: true,
    });
    expect(t3.deal.transitioned).toBe(false);
    expect(t3.capi.ready).toBe(true);
    expect(t3.capi.deduplicated).toBe(true);
  });

  it("POST /api/admin/consultant-chat возвращает sandboxTrace с Lead payload в режиме sandbox", async () => {
    callSalesConsultantMock.mockResolvedValueOnce({
      ok: true,
      reply: "Отлично, записал вас на демо!",
      suggestApply: true,
      qualified: true,
      qualificationReason: "Салон красоты, 30 лидов/день",
      model: "openai/gpt-4o-mini",
    });

    const res = await consultantChatPost(
      new Request("https://agent.ai-pro-school.kz/api/admin/consultant-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Хотим демо для салона",
          userId: "9111222333",
          sandbox: {
            enabled: true,
            adId: "120299887766",
            campaignId: "12029900",
            ctwaClid: "ctwa_demo_777",
            phone: "8 701 000 11 22",
            previousStage: "in_progress",
            alreadyQualified: false,
          },
        }),
      })
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.qualified).toBe(true);
    expect(json.qualificationReason).toBe("Салон красоты, 30 лидов/день");
    expect(json.sandboxTrace.dryRun).toBe(true);
    expect(json.sandboxTrace.deal.stage).toBe("qualified");
    expect(json.sandboxTrace.capi.payload.data[0].event_name).toBe("Lead");
    expect(json.sandboxTrace.capi.payload.data[0].custom_data.ad_id).toBe(
      "120299887766"
    );
  });
});
