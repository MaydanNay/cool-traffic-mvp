import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAYDI_BRAND, TARGET_BRAND, brandHome, getClientBrand, resolveBrandForHost } from "./brand";
import { getClientModules, getClientProducts, isModuleAllowedByClient } from "./client-products";
import { buildOgMetadata } from "./og-metadata";
import { META_AUDIT_PRESETS, runMetaAdsAudit } from "./meta-ads-audit";

const clear = () => ["NAME", "COLOR", "LOGO"].forEach((k) => vi.stubEnv(`CLIENT_BRAND_${k}`, ""));
beforeEach(() => {
  clear();
  vi.stubEnv("CLIENT_PRODUCTS", "");
  vi.stubEnv("CLIENT_MODULES", "");
});
afterEach(() => vi.unstubAllEnvs());

const cool = () => {
  vi.stubEnv("CLIENT_BRAND_NAME", "Cool Traffic");
  vi.stubEnv("CLIENT_BRAND_COLOR", "blue");
  vi.stubEnv("CLIENT_PRODUCTS", "ads, analytics");
};

describe("Бренд клиента", () => {
  it("без настроек ничего не меняет", () => {
    expect(getClientBrand()).toBeNull();
    expect(getClientProducts()).toBeNull();
    expect(resolveBrandForHost("target.maydi.net")).toEqual(TARGET_BRAND);
    expect(brandHome(MAYDI_BRAND)).toBe("/?hub=1");
    expect(isModuleAllowedByClient("crm_core")).toBe(true);
  });

  it("действует на любом домене и сразу открывает рекламу", () => {
    cool();
    for (const host of ["traffic.maydi.net", "target.maydi.net", null]) {
      expect(resolveBrandForHost(host)).toMatchObject({
        key: "client",
        name: "Cool Traffic",
        accent: "blue",
      });
    }
    expect(brandHome(getClientBrand()!)).toBe("/");
  });

  it("выключает продукты, которых нет в списке", () => {
    cool();
    expect(isModuleAllowedByClient("ads_control")).toBe(true);
    expect(isModuleAllowedByClient("capi_sync")).toBe(true);
    expect(isModuleAllowedByClient("crm_core")).toBe(false);
    expect(isModuleAllowedByClient("ai_reputation")).toBe(false);
    vi.stubEnv("CLIENT_PRODUCTS", "adz");
    expect(isModuleAllowedByClient("ads_control")).toBe(false);
  });

  it("с отделом продаж оставляет выбор продукта", () => {
    cool();
    vi.stubEnv("CLIENT_PRODUCTS", "ads,sales");
    expect(brandHome(getClientBrand()!)).toBe("/?hub=1");
  });

  it("берёт логотип только с https или своего сервера", () => {
    cool();
    for (const [raw, logo] of [
      ["/logo.svg", "/logo.svg"],
      ["https://a.kz/l.png", "https://a.kz/l.png"],
      ["//a.kz/l.png", undefined],
      ["javascript:1", undefined],
    ]) {
      vi.stubEnv("CLIENT_BRAND_LOGO", raw);
      expect(getClientBrand()?.logo).toBe(logo);
    }
  });

  it("не показывает maydi в карточке ссылки и в аудите", () => {
    cool();
    const meta = buildOgMetadata({ headers: { get: (n) => (n === "host" ? "target.maydi.net" : null) } });
    expect(
      JSON.stringify({ ...meta, metadataBase: null, openGraph: { ...meta.openGraph, url: "" } })
    ).not.toMatch(/maydi/i);
    const input = { ...META_AUDIT_PRESETS[0], usdToKztRate: 500 };
    expect(runMetaAdsAudit({ ...input, clientBrand: "Cool Traffic" }).messengerSummary).not.toMatch(
      /maydi|Рекомендуемый шаг/
    );
    expect(runMetaAdsAudit(input).messengerSummary).toMatch(/Команда maydi/);
  });

  it("поддерживает точечный список CLIENT_MODULES и одиночные продукты", () => {
    vi.stubEnv("CLIENT_BRAND_NAME", "Audit Client");
    vi.stubEnv("CLIENT_MODULES", "sales_ai_audit");
    expect(getClientModules()).toEqual(["sales_ai_audit"]);
    expect(getClientProducts()).toEqual(["sales"]);
    expect(isModuleAllowedByClient("sales_ai_audit")).toBe(true);
    expect(isModuleAllowedByClient("crm_core")).toBe(false);
    expect(isModuleAllowedByClient("ai_consultant")).toBe(false);
    expect(isModuleAllowedByClient("ads_control")).toBe(false);
    expect(brandHome(getClientBrand()!)).toBe("/");

    vi.stubEnv("CLIENT_MODULES", "ai_reputation");
    expect(getClientProducts()).toEqual(["reputation"]);
    expect(isModuleAllowedByClient("ai_reputation")).toBe(true);
    expect(isModuleAllowedByClient("crm_core")).toBe(false);
    expect(getClientBrand()?.pageTitle).toBe("Audit Client — AI-репутация");
    expect(brandHome(getClientBrand()!)).toBe("/");

    vi.stubEnv("CLIENT_MODULES", "unknown_xyz");
    expect(getClientModules()).toEqual([]);
    expect(getClientProducts()).toEqual([]);
    expect(isModuleAllowedByClient("crm_core")).toBe(false);
    expect(isModuleAllowedByClient("amocrm_sync")).toBe(false);
  });

  it("пересекает CLIENT_PRODUCTS и CLIENT_MODULES и корректно считает brandHome", () => {
    vi.stubEnv("CLIENT_BRAND_NAME", "Sales Client");
    vi.stubEnv("CLIENT_PRODUCTS", "sales");
    vi.stubEnv("CLIENT_MODULES", "crm_core,ai_consultant");
    expect(getClientProducts()).toEqual(["sales"]);
    expect(isModuleAllowedByClient("crm_core")).toBe(true);
    expect(isModuleAllowedByClient("ai_consultant")).toBe(true);
    expect(isModuleAllowedByClient("sales_ai_audit")).toBe(false);
    expect(isModuleAllowedByClient("ai_reputation")).toBe(false);
    expect(isModuleAllowedByClient("amocrm_sync")).toBe(true);
    expect(isModuleAllowedByClient("bitrix24_sync")).toBe(true);
    expect(isModuleAllowedByClient("web_lead_webhook")).toBe(true);

    vi.stubEnv("CLIENT_MODULES", "");
    vi.stubEnv("CLIENT_PRODUCTS", "reputation");
    expect(brandHome(getClientBrand()!)).toBe("/");

    vi.stubEnv("CLIENT_PRODUCTS", "ads,reputation");
    expect(brandHome(getClientBrand()!)).toBe("/?hub=1");
  });
});
