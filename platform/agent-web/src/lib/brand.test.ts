import { describe, expect, it } from "vitest";
import { AIPRO_BRAND, MAYDI_BRAND, TARGET_BRAND, TRAFFIC_BRAND, brandHome, resolveBrandForHost } from "./brand";

describe("resolveBrandForHost", () => {
  it("возвращает AI Pro School для доменов ai-pro-school.kz", () => {
    expect(resolveBrandForHost("agent.ai-pro-school.kz")).toEqual(AIPRO_BRAND);
    expect(resolveBrandForHost("agent.ai-pro-school.kz:443")).toEqual(AIPRO_BRAND);
    expect(resolveBrandForHost("crm.ai-pro-school.kz")).toEqual(AIPRO_BRAND);
    expect(resolveBrandForHost("ai-pro-school.kz")).toEqual(AIPRO_BRAND);
    expect(resolveBrandForHost("agent.ai-pro-school.kz, 127.0.0.1:3003")).toEqual(
      AIPRO_BRAND
    );
  });

  it("возвращает монохромный бренд maydi Target для target.maydi.net", () => {
    expect(resolveBrandForHost("target.maydi.net")).toEqual(TARGET_BRAND);
    expect(resolveBrandForHost("target.maydi.net:443")).toEqual(TARGET_BRAND);
    expect(resolveBrandForHost("target.maydi.net")?.monochrome).toBe(true);
  });

  it("возвращает синий клиентский бренд Cool Traffic для traffic.maydi.net", () => {
    expect(resolveBrandForHost("traffic.maydi.net")).toEqual(TRAFFIC_BRAND);
    expect(resolveBrandForHost("traffic.maydi.net:443")).toEqual(TRAFFIC_BRAND);
    expect(TRAFFIC_BRAND).toMatchObject({
      key: "client",
      name: "Cool Traffic",
      accent: "blue",
      defaultHome: "/ads",
    });
    expect(brandHome(TRAFFIC_BRAND)).toBe("/ads");
  });

  it("возвращает maydi для остальных maydi.net, localhost и пустых значений", () => {
    expect(resolveBrandForHost("app.maydi.net")).toEqual(MAYDI_BRAND);
    expect(resolveBrandForHost("ads.maydi.net")).toEqual(MAYDI_BRAND);
    expect(resolveBrandForHost("sales.maydi.net")).toEqual(MAYDI_BRAND);
    expect(resolveBrandForHost("localhost:3003")).toEqual(MAYDI_BRAND);
    expect(resolveBrandForHost("fake-ai-pro-school.kz")).toEqual(MAYDI_BRAND);
    expect(resolveBrandForHost(null)).toEqual(MAYDI_BRAND);
    expect(resolveBrandForHost(undefined)).toEqual(MAYDI_BRAND);
    expect(resolveBrandForHost("")).toEqual(MAYDI_BRAND);
  });
});
