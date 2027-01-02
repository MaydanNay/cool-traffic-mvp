import { describe, expect, it } from "vitest";
import {
  buildPersonalKp,
  estimateSetupRange,
  KP_PRESETS,
} from "@/lib/kp-builder";
import { CATALOG_CATEGORIES, SERVICE_CATALOG } from "@/lib/service-catalog";

describe("Конструктор персонального КП (kp-builder)", () => {
  it("все ID модулей в KP_PRESETS существуют в SERVICE_CATALOG", () => {
    const validIds = new Set(SERVICE_CATALOG.map((item) => item.id));
    expect(KP_PRESETS.length).toBeGreaterThanOrEqual(4);
    for (const preset of KP_PRESETS) {
      expect(preset.selectedIds.length).toBeGreaterThan(0);
      for (const id of preset.selectedIds) {
        expect(validIds.has(id)).toBe(true);
      }
    }
  });

  it("estimateSetupRange корректно считает сроки запуска для 0, 1, 2 и 5 модулей", () => {
    expect(estimateSetupRange([])).toBe("Не выбрано");
    expect(estimateSetupRange([SERVICE_CATALOG[0]])).toBe(SERVICE_CATALOG[0].setupTime);
    expect(estimateSetupRange(SERVICE_CATALOG.slice(0, 2))).toBe("1–3 дня");
    expect(estimateSetupRange(SERVICE_CATALOG.slice(0, 5))).toBe("2–5 дней");
  });

  it("срок связки не меньше срока самого долгого модуля", () => {
    const pick = (...ids: string[]) => SERVICE_CATALOG.filter((i) => ids.includes(i.id));
    expect(estimateSetupRange(pick("custom-marketplace", "ai-seller", "omnichannel-support-desk"))).toBe(
      "5–10 дней"
    );
    expect(estimateSetupRange(pick("business-automation-hub", "ai-seller"))).toBe("2–4 дня");
  });

  it("buildPersonalKp формирует чистое КП без Markdown для WA/TG и дедуплицирует требования", () => {
    const kp = buildPersonalKp({
      companyName: "DentPro",
      contactName: "Алия",
      niche: "Стоматология, Алматы",
      audience: "owner",
      deployment: "dedicated",
      selectedIds: ["crm-attribution", "ai-seller", "ai-seller"],
      priceText: "150 000 ₸ / мес",
      managerName: "Майдан",
      extraNote: "Пилот на 1 филиал",
    });

    expect(kp.selectedItems).toHaveLength(2);
    expect(kp.headline).toContain("DentPro");
    expect(kp.deploymentLabel).toContain("Dedicated");
    expect(kp.estimatedSetup).toBe("1–3 дня");

    // Уникальность требований
    const lowerReqs = kp.requirements.map((r) => r.toLowerCase());
    expect(new Set(lowerReqs).size).toBe(lowerReqs.length);

    // Мессенджерный текст не содержит Markdown-артефактов
    expect(kp.messengerText).toContain("Здравствуйте, Алия!");
    expect(kp.messengerText).toContain("DentPro");
    expect(kp.messengerText).toContain("150 000 ₸ / мес");
    expect(kp.messengerText).toContain("Майдан");
    expect(kp.messengerText).not.toMatch(/\*\*|^#|\[[^\]]+\]\(/m);

    // Полный Markdown содержит ключевые секции
    expect(kp.markdownText).toContain("# Персональное предложение maydi для «DentPro»");
    expect(kp.markdownText).toContain("## Выбранные модули");
    expect(kp.markdownText).toContain("## Что потребуется для старта");
    expect(kp.markdownText).toContain("## Как проходит запуск");
  });

  it("безопасно работает при пустом списке модулей", () => {
    const kp = buildPersonalKp({
      audience: "targetologist",
      deployment: "saas",
      selectedIds: [],
    });
    expect(kp.selectedItems).toHaveLength(0);
    expect(kp.estimatedSetup).toBe("Не выбрано");
    expect(kp.messengerText).toContain("пока не выбраны");
  });

  it("в каталоге есть все решения категорий team, content и turnkey без упоминаний сторонних проектов и репозиториев", () => {
    const expectedTeamIds = ["team-telegram-tracker", "executive-team-pro", "ai-audio-analysis"];
    const teamItems = SERVICE_CATALOG.filter((item) => item.category === "team");
    expect(teamItems.map((i) => i.id)).toEqual(expectedTeamIds);

    const expectedContentIds = ["ai-content-factory", "autoposting"];
    const contentItems = SERVICE_CATALOG.filter((item) => item.category === "content");
    expect(contentItems.map((i) => i.id)).toEqual(expectedContentIds);

    const expectedIds = [
      "corporate-ai-workspace",
      "business-automation-hub",
      "custom-marketplace",
      "omnichannel-support-desk",
      "bi-owner-dashboard",
      "smart-document-archive",
      "corporate-wiki-portal",
      "erp-operations-contour",
      "1c-integration",
    ];
    const turnkeyItems = SERVICE_CATALOG.filter((item) => item.category === "turnkey");
    expect(turnkeyItems.map((i) => i.id)).toEqual(expectedIds);

    const allIds = SERVICE_CATALOG.map((item) => item.id);
    expect(new Set(allIds).size).toBe(allIds.length);

    for (const item of [...teamItems, ...contentItems, ...turnkeyItems]) {
      expect(item.workflowSteps.length).toBeGreaterThanOrEqual(3);
      expect(item.features.length).toBeGreaterThanOrEqual(3);
      expect(item.clientRequirements.length).toBeGreaterThanOrEqual(2);
    }

    const serialized = JSON.stringify({ CATALOG_CATEGORIES, SERVICE_CATALOG });
    const forbidden =
      /github|open[-\s]?source|опенсорс|репозитор|\bdocker\b|\bn8n\b|\bdify\b|open\s*webui|anythingllm|ragflow|langflow|activepieces|medusa|mercur|saleor|chatwoot|\btwenty\b|erpnext|metabase|directus|nocodb|documenso|paperless|bookstack|\boutline\b|\bumami\b|matomo|flowise|cal\.com|maydi_content|aiogram|fastembed|faster-whisper|mixai|mimora|\bberi\b/i;
    expect(serialized).not.toMatch(forbidden);
  });
});
