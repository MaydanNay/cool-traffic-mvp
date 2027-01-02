import { describe, expect, it } from "vitest";
import {
  META_AUDIT_PRESETS,
  mapCoolTrafficCreativesToRows,
  parseLocaleNumber,
  parseMetaAdsCsv,
  runMetaAdsAudit,
} from "./meta-ads-audit";

const FORBIDDEN_WORDS = [
  "github",
  "open-source",
  "опенсорс",
  "docker",
  "n8n",
  "mixai",
  "mimora",
  "beri",
];

describe("meta-ads-audit", () => {
  it("корректно разбирает локализованные числа", () => {
    expect(parseLocaleNumber("12 500,50 ₸")).toBeCloseTo(12500.5, 2);
    expect(parseLocaleNumber("$1,250.75")).toBeCloseTo(1250.75, 2);
    expect(parseLocaleNumber("3,45%")).toBeCloseTo(3.45, 2);
    expect(parseLocaleNumber("—")).toBe(0);
    expect(parseLocaleNumber("1\u00A0200")).toBe(1200);
    // Регрессионные проверки для дробных метрик и разделителей тысяч.
    expect(parseLocaleNumber("0,875%", { isDecimalMetric: true })).toBeCloseTo(0.875, 3);
    expect(parseLocaleNumber("2,125", { isDecimalMetric: true })).toBeCloseTo(2.125, 3);
    expect(parseLocaleNumber("0,500")).toBeCloseTo(0.5, 3);
    expect(parseLocaleNumber("1,250")).toBe(1250);
  });

  it("не путает колонки цены (Cost per result / CPC / Цена за результат) со счётчиками", () => {
    const csvEn = [
      "Campaign name,Ad name,Amount spent (USD),Cost per result,CPC (cost per link click),Impressions,CTR (all),Frequency",
      "Main,Ad 1,100.00,12.50,0.45,10000,\"0,875%\",\"2,125\"",
    ].join("\n");

    const parsedEn = parseMetaAdsCsv(csvEn);
    expect(parsedEn.rows).toHaveLength(1);
    expect(parsedEn.rows[0].leads).toBe(0);
    expect(parsedEn.rows[0].clicks).toBe(0);
    expect(parsedEn.rows[0].ctrPct).toBeCloseTo(0.875, 3);
    expect(parsedEn.rows[0].frequency).toBeCloseTo(2.125, 3);
    expect(parsedEn.warnings.some((w) => w.includes("не найдена"))).toBe(true);

    const csvRu = [
      "Название кампании;Название объявления;Потраченная сумма;Цена за результат;Стоимость клика;Показы",
      "Основная;Объявление 1;50 000;2 500;120;20 000",
    ].join("\n");

    const parsedRu = parseMetaAdsCsv(csvRu);
    expect(parsedRu.rows).toHaveLength(1);
    expect(parsedRu.rows[0].leads).toBe(0);
    expect(parsedRu.rows[0].clicks).toBe(0);
    expect(parsedRu.warnings.some((w) => w.includes("не найдена"))).toBe(true);
  });

  it("парсит RU CSV с точкой с запятой, пробелами и игнорирует итоговую строку", () => {
    const csv = [
      "\uFEFFНазвание кампании;Название объявления;Потраченная сумма;Показы;Клики по ссылке;Результаты;Частота",
      "Имплантация;Reels врач;128 000,50;64 500;1 420;52;2,1",
      "Имплантация;Статика акция;74 000;38 200;245;0;2,8",
      "Итого;;202 000,50;102 700;1 665;52;2,4",
      ";;202 000,50;102 700;1 665;52;2,4",
    ].join("\r\n");

    const result = parseMetaAdsCsv(csv);
    expect(result.detectedCurrency).toBe("KZT");
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      campaignName: "Имплантация",
      adName: "Reels врач",
      spend: 128000.5,
      impressions: 64500,
      clicks: 1420,
      leads: 52,
    });
    expect(result.rows[0].frequency).toBeCloseTo(2.1, 2);
    expect(result.warnings.some((w) => w.includes("Пропущено итоговых"))).toBe(true);
  });

  it("парсит EN CSV с кавычками и авто-детектом USD с конвертацией в KZT", () => {
    const csv = [
      "Campaign name,Ad name,Amount spent (USD),Impressions,Link clicks,Results,Frequency",
      '"Sales, KZ","Video ""Best offer"", v1",100.50,15000,320,12,2.2',
      '"Sales, KZ","Static banner",50.00,9000,45,0,3.8',
    ].join("\n");

    const parsed = parseMetaAdsCsv(csv);
    expect(parsed.detectedCurrency).toBe("USD");
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0].adName).toBe('Video "Best offer", v1');

    const report = runMetaAdsAudit({
      clientName: "Тест",
      niche: "Услуги",
      periodLabel: "30 дней",
      targetCplKzt: 3000,
      currency: parsed.detectedCurrency,
      usdToKztRate: 500,
      rows: parsed.rows,
    });
    expect(report.totalSpendKzt).toBeCloseTo(75250, 0);
    expect(report.killList).toHaveLength(1);
    expect(report.killList[0].wastedSpendKzt).toBeCloseTo(25000, 0);
  });

  it("обрабатывает пустой CSV без падения", () => {
    const parsed = parseMetaAdsCsv("   ");
    expect(parsed.rows).toHaveLength(0);
    expect(parsed.warnings.length).toBeGreaterThan(0);

    const report = runMetaAdsAudit({
      clientName: "Пустой",
      niche: "Тест",
      periodLabel: "7 дней",
      targetCplKzt: 2000,
      currency: "KZT",
      usdToKztRate: 500,
      rows: [],
    });
    expect(report.healthScore).toBe(0);
    expect(report.wastedSpendKzt).toBe(0);
  });

  it("корректно рассчитывает аудит и чистоту текста на всех 3 демо-пресетах", () => {
    expect(META_AUDIT_PRESETS).toHaveLength(3);

    for (const preset of META_AUDIT_PRESETS) {
      const report = runMetaAdsAudit({
        clientName: preset.clientName,
        niche: preset.niche,
        periodLabel: preset.periodLabel,
        targetCplKzt: preset.targetCplKzt,
        currency: preset.currency,
        usdToKztRate: 500,
        rows: preset.rows,
      });

      expect(report.healthScore).toBeGreaterThanOrEqual(10);
      expect(report.healthScore).toBeLessThanOrEqual(98);
      expect(["A", "B", "C", "D"]).toContain(report.grade);
      expect(report.wastedSpendKzt).toBeGreaterThan(0);
      expect(report.killList.length).toBeGreaterThan(0);
      expect(report.scaleList.length).toBeGreaterThan(0);
      expect(report.actionPlan7Days).toHaveLength(4);
      expect(report.potentialExtraLeads).toBe(
        Math.floor(report.wastedSpendKzt / preset.targetCplKzt)
      );

      // Проверка чистоты текста для мессенджеров (без Markdown).
      expect(report.messengerSummary).not.toMatch(/\*\*|^##|\]\(http|```/m);

      // Проверка отсутствия запрещённых слов и старых брендов.
      const combined = JSON.stringify({ preset, report }).toLowerCase();
      for (const word of FORBIDDEN_WORDS) {
        expect(combined).not.toContain(word);
      }
    }
  });

  it("выбирает тариф по порогу бюджета и слива", () => {
    const big = runMetaAdsAudit({
      clientName: "Крупный",
      niche: "Медицина",
      periodLabel: "30 дней",
      targetCplKzt: 3000,
      currency: "KZT",
      usdToKztRate: 500,
      rows: [
        {
          id: "1",
          campaignName: "C1",
          adName: "A1",
          spend: 420000,
          impressions: 120000,
          clicks: 2400,
          leads: 140,
          frequency: 2.0,
        },
      ],
    });
    expect(big.recommendedOffer.tier).toBe("agency_full");

    const small = runMetaAdsAudit({
      clientName: "Малый",
      niche: "Услуги",
      periodLabel: "30 дней",
      targetCplKzt: 2000,
      currency: "KZT",
      usdToKztRate: 500,
      rows: [
        {
          id: "1",
          campaignName: "C1",
          adName: "A1",
          spend: 120000,
          impressions: 50000,
          clicks: 1100,
          leads: 65,
          frequency: 1.9,
        },
      ],
    });
    expect(small.recommendedOffer.tier).toBe("ai_targetolog");
  });

  it("маппит креативы из ответа cool-traffic-mvp", () => {
    const rows = mapCoolTrafficCreativesToRows([
      {
        ad_id: "123",
        ad_name: "Reels тест",
        campaign_name: "Кампания 1",
        spend: 55000,
        impressions: 21000,
        clicks: 430,
        leads: 22,
        cpl: 2500,
      },
      null,
      { ad_id: "empty", spend: 0, impressions: 0, leads: 0 },
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: "123",
      adName: "Reels тест",
      campaignName: "Кампания 1",
      spend: 55000,
      impressions: 21000,
      clicks: 430,
      leads: 22,
      cpl: 2500,
    });
  });
});
