import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  leadFindFirstMock,
  leadUpdateMock,
  dealFindFirstMock,
  dealUpdateMock,
  dealStageHistoryCreateMock,
  enqueueCrmOutboxEventMock,
  isWorkspaceModuleEnabledMock,
} = vi.hoisted(() => ({
  leadFindFirstMock: vi.fn(),
  leadUpdateMock: vi.fn(),
  dealFindFirstMock: vi.fn(),
  dealUpdateMock: vi.fn(),
  dealStageHistoryCreateMock: vi.fn(),
  enqueueCrmOutboxEventMock: vi.fn(async () => ({ queued: true, id: "ob_1" })),
  isWorkspaceModuleEnabledMock: vi.fn(async () => true),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    lead: {
      findFirst: leadFindFirstMock,
      update: leadUpdateMock,
    },
    deal: {
      findFirst: dealFindFirstMock,
      update: dealUpdateMock,
    },
    dealStageHistory: {
      create: dealStageHistoryCreateMock,
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn({
        lead: { update: leadUpdateMock },
        deal: { update: dealUpdateMock },
        dealStageHistory: { create: dealStageHistoryCreateMock },
      }),
  },
}));

vi.mock("@/lib/integrations/outbox", () => ({
  enqueueCrmOutboxEvent: enqueueCrmOutboxEventMock,
}));

vi.mock("@/lib/workspace-modules", () => ({
  isWorkspaceModuleEnabled: isWorkspaceModuleEnabledMock,
}));

import { autoQualifyCrmDealByChannel } from "@/lib/crm-service";
import { MAYDI_WHATSAPP_PRESET } from "@/lib/sales-prompt";

describe("autoQualifyCrmDealByChannel и пресет maydi WhatsApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("переводит сделку new -> qualified и ставит идемпотентный cool_traffic_capi при включённых модулях", async () => {
    leadFindFirstMock.mockResolvedValueOnce({
      id: "lead_1",
      status: "NEW",
      phone: "77015556677",
      platformUserId: "77015556677",
      attrSource: "whatsapp",
      adId: "12029988",
      campaignId: "camp_1",
      ctwaClid: "ctwa_999",
    });
    dealFindFirstMock.mockResolvedValueOnce({
      id: "deal_1",
      stage: "new",
      amount: 0,
      currency: "KZT",
      source: "whatsapp",
      adId: "12029988",
      campaignId: "camp_1",
      ctwaClid: "ctwa_999",
    });
    dealUpdateMock.mockResolvedValueOnce({
      id: "deal_1",
      stage: "qualified",
      amount: 0,
      currency: "KZT",
      source: "whatsapp",
      adId: "12029988",
      campaignId: "camp_1",
      ctwaClid: "ctwa_999",
      updatedAt: new Date("2026-12-25T02:00:00Z"),
    });
    isWorkspaceModuleEnabledMock.mockResolvedValue(true);

    const res = await autoQualifyCrmDealByChannel({
      workspaceId: "default",
      channel: "whatsapp",
      platformUserId: "77015556677",
      phone: "77015556677",
      reason: "Клиника в Алматы, 40 заявок в день, хочет демо",
    });

    expect(res).toEqual({
      ok: true,
      updated: true,
      dealId: "deal_1",
      capiQueued: true,
    });
    expect(dealUpdateMock).toHaveBeenCalledWith({
      where: { id: "deal_1" },
      data: { stage: "qualified" },
    });
    expect(leadUpdateMock).toHaveBeenCalledWith({
      where: { id: "lead_1" },
      data: { status: "QUALIFIED" },
    });
    expect(dealStageHistoryCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          dealId: "deal_1",
          fromStage: "new",
          toStage: "qualified",
          changedBy: "ai_sales_agent",
          note: "Клиника в Алматы, 40 заявок в день, хочет демо",
        }),
      })
    );
    expect(enqueueCrmOutboxEventMock).toHaveBeenCalledWith(
      expect.objectContaining({
        target: "cool_traffic_capi",
        eventType: "deal.capi_conversion",
        idempotencyKey: "deal:deal_1:stage:qualified",
        payload: expect.objectContaining({
          event_id: "deal:deal_1:stage:qualified",
          stage: "qualified",
          ctwa_clid: "ctwa_999",
          ad_id: "12029988",
        }),
      })
    );
  });

  it("не создаёт дублей, если сделка уже qualified/won/lost", async () => {
    leadFindFirstMock.mockResolvedValueOnce({
      id: "lead_1",
      phone: "77015556677",
    });
    // Prisma-фильтр stage: { in: ["new", "in_progress"] } возвращает null
    dealFindFirstMock.mockResolvedValueOnce(null);

    const res = await autoQualifyCrmDealByChannel({
      channel: "whatsapp",
      platformUserId: "77015556677",
    });

    expect(res).toEqual({ ok: true, updated: false });
    expect(dealUpdateMock).not.toHaveBeenCalled();
    expect(enqueueCrmOutboxEventMock).not.toHaveBeenCalled();
  });

  it("обновляет стадию в CRM, но не ставит cool_traffic_capi при выключенном capi_sync", async () => {
    leadFindFirstMock.mockResolvedValueOnce({
      id: "lead_2",
      status: "CONVERTED",
      phone: "77020001122",
      platformUserId: "77020001122",
      attrSource: "whatsapp",
      adId: "12020001",
      campaignId: null,
      ctwaClid: "ctwa_2",
    });
    dealFindFirstMock.mockResolvedValueOnce({
      id: "deal_2",
      stage: "in_progress",
      amount: 0,
      currency: "KZT",
      source: "whatsapp",
      adId: "12020001",
      campaignId: null,
      ctwaClid: "ctwa_2",
    });
    dealUpdateMock.mockResolvedValueOnce({
      id: "deal_2",
      stage: "qualified",
      amount: 0,
      currency: "KZT",
      source: "whatsapp",
      adId: "12020001",
      campaignId: null,
      ctwaClid: "ctwa_2",
      updatedAt: new Date("2026-12-25T02:05:00Z"),
    });
    isWorkspaceModuleEnabledMock.mockImplementation(
      async (_ws: string, key: string) => key !== "capi_sync"
    );

    const res = await autoQualifyCrmDealByChannel({
      channel: "whatsapp",
      platformUserId: "77020001122",
    });

    expect(res).toEqual({
      ok: true,
      updated: true,
      dealId: "deal_2",
      capiQueued: false,
    });
    expect(enqueueCrmOutboxEventMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ target: "cool_traffic_capi" })
    );
    expect(leadUpdateMock).not.toHaveBeenCalled();
  });

  it("пресет MAYDI_WHATSAPP_PRESET содержит тег авто-квалификации, 4 продукта и чистый welcome без Markdown", () => {
    expect(MAYDI_WHATSAPP_PRESET.promptBase).toContain("<<<CRM_QUALIFIED");
    expect(MAYDI_WHATSAPP_PRESET.promptBase).toContain("CRM_QUALIFIED>>>");
    expect(MAYDI_WHATSAPP_PRESET.knowledgeBase).toContain("Отдел продаж");
    expect(MAYDI_WHATSAPP_PRESET.knowledgeBase).toContain("Управление рекламой");
    expect(MAYDI_WHATSAPP_PRESET.knowledgeBase).toContain("Управление командой");
    expect(MAYDI_WHATSAPP_PRESET.knowledgeBase).toContain("Отдельные интеграции");
    expect(MAYDI_WHATSAPP_PRESET.welcomeMessage).not.toMatch(/\*\*|^#|\[[^\]]+\]\(/m);
  });
});
