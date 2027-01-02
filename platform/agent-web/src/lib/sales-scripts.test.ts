import { describe, expect, it } from "vitest";
import {
  buildSalesScripts,
  calculateLossRoi,
  formatKzt,
  NICHE_PRESETS,
  SCRIPT_CATEGORIES,
  SCRIPT_PRODUCTS,
} from "@/lib/sales-scripts";

describe("formatKzt", () => {
  it("форматирует суммы в тенге с пробелами и защищает от отрицательных значений", () => {
    expect(formatKzt(1500000)).toBe("1 500 000 ₸");
    expect(formatKzt(0)).toBe("0 ₸");
    expect(formatKzt(-250)).toBe("0 ₸");
    expect(formatKzt(12345.6)).toBe("12 346 ₸");
  });
});

describe("calculateLossRoi", () => {
  it("корректно рассчитывает месячный поток и упущенную выручку", () => {
    const res = calculateLossRoi({
      leadsPerDay: 20,
      avgCheckKzt: 50000,
      lostPct: 25,
      conversionPct: 20,
    });
    expect(res.monthlyLeads).toBe(600);
    expect(res.lostLeadsPerMonth).toBe(150);
    expect(res.lostDealsPerMonth).toBe(30);
    expect(res.lostRevenuePerMonthKzt).toBe(1500000);
    expect(res.lostRevenueFormatted).toBe("1 500 000 ₸");
  });

  it("зажимает крайние и отрицательные значения в безопасных диапазонах", () => {
    const zero = calculateLossRoi({
      leadsPerDay: -10,
      avgCheckKzt: -500,
      lostPct: -20,
      conversionPct: 0,
    });
    expect(zero.monthlyLeads).toBe(0);
    expect(zero.lostRevenuePerMonthKzt).toBe(0);

    const capped = calculateLossRoi({
      leadsPerDay: 10000,
      avgCheckKzt: 1000,
      lostPct: 140,
      conversionPct: 200,
    });
    expect(capped.monthlyLeads).toBe(150000);
    expect(capped.lostLeadsPerMonth).toBe(142500);
    expect(capped.lostDealsPerMonth).toBe(142500);
  });
});

describe("buildSalesScripts", () => {
  it("возвращает 15 чистых скриптов без Markdown и старых брендов во всех 5 категориях", () => {
    const { roi, scripts, fullFollowupChain } = buildSalesScripts({
      clientName: "Алия",
      companyName: "DentLux",
      niche: "стоматология",
      productFocus: "ai_seller",
      tone: "business",
      priceText: "от 150 000 ₸/мес",
      managerName: "Тимур",
      catalogUrl: "https://agent.ai-pro-school.kz/catalog",
      roi: {
        leadsPerDay: 25,
        avgCheckKzt: 40000,
        lostPct: 20,
        conversionPct: 20,
      },
    });

    expect(scripts).toHaveLength(15);
    const categoriesPresent = new Set(scripts.map((s) => s.category));
    for (const cat of SCRIPT_CATEGORIES) {
      expect(categoriesPresent.has(cat.id)).toBe(true);
    }

    for (const s of scripts) {
      expect(s.text).not.toContain("**");
      expect(s.text).not.toContain("###");
      expect(s.text).not.toContain("](");
      expect(s.text).not.toMatch(/MixAI|Mimora|Beri/i);
      expect(s.text).toContain("Алия");
      expect(s.text).toContain("Тимур");
    }

    const expensive = scripts.find((s) => s.id === "obj-expensive");
    expect(expensive?.text).toContain(roi.lostRevenueFormatted);
    expect(expensive?.text).toContain("от 150 000 ₸/мес");

    const day3 = scripts.find((s) => s.id === "followup-d3");
    expect(day3?.text).toContain(roi.lostRevenueFormatted);
    expect(day3?.text).toContain("DentLux");

    expect(fullFollowupChain).toContain("День 1");
    expect(fullFollowupChain).toContain("День 3");
    expect(fullFollowupChain).toContain("День 7");
  });

  it("различает тона и делает короткий вариант компактнее делового", () => {
    const base = {
      clientName: "Ерлан",
      companyName: "AutoKZ",
      niche: "автобизнес",
      productFocus: "full_maydi" as const,
      roi: {
        leadsPerDay: 15,
        avgCheckKzt: 500000,
        lostPct: 20,
        conversionPct: 10,
      },
    };
    const business = buildSalesScripts({ ...base, tone: "business" });
    const friendly = buildSalesScripts({ ...base, tone: "friendly" });
    const short = buildSalesScripts({ ...base, tone: "short" });

    expect(business.scripts[0].text).not.toBe(friendly.scripts[0].text);
    expect(short.scripts[0].text.length).toBeLessThan(
      business.scripts[0].text.length
    );
  });

  it("все 8 продуктов SCRIPT_PRODUCTS генерируют 15 чистых скриптов без запрещённых упоминаний", () => {
    expect(SCRIPT_PRODUCTS).toHaveLength(8);
    const forbidden =
      /github|open[-\s]?source|опенсорс|репозитор|\bdocker\b|\bn8n\b|\bdify\b|open\s*webui|anythingllm|ragflow|langflow|activepieces|medusa|mercur|saleor|chatwoot|\btwenty\b|erpnext|metabase|directus|nocodb|documenso|paperless|bookstack|\boutline\b|\bumami\b|matomo|flowise|cal\.com|mixai|mimora|\bberi\b/i;

    for (const product of SCRIPT_PRODUCTS) {
      const { scripts } = buildSalesScripts({
        clientName: "Данияр",
        companyName: "Nomad Group",
        niche: "B2B-услуги",
        productFocus: product.id,
        tone: "business",
        priceText: "от 250 000 ₸",
        managerName: "Асет",
        roi: {
          leadsPerDay: 20,
          avgCheckKzt: 100000,
          lostPct: 20,
          conversionPct: 15,
        },
      });
      expect(scripts).toHaveLength(15);
      for (const s of scripts) {
        expect(s.text).not.toContain("**");
        expect(s.text).not.toContain("###");
        expect(s.text).not.toContain("](");
        expect(s.text).not.toMatch(forbidden);
      }
    }
  });

  it("каждый нишевый пресет подставляет именно свой painHook в холодное касание", () => {
    for (const preset of NICHE_PRESETS) {
      const { scripts } = buildSalesScripts({
        clientName: "Иван",
        niche: preset.nicheText,
        productFocus: "ai_seller",
        tone: "business",
        roi: {
          leadsPerDay: preset.defaultLeadsPerDay,
          avgCheckKzt: preset.defaultAvgCheckKzt,
          lostPct: preset.defaultLostPct,
          conversionPct: preset.defaultConversionPct,
        },
      });
      const cold = scripts.find((s) => s.id === "first-cold");
      expect(cold?.text).toContain(preset.painHook);
    }
  });
});
