import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "./prisma";
import {
  getActiveProductEntries,
  getDefaultSalesHref,
  getSingleProductHref,
  getWorkspaceProductAccess,
} from "./product-access";
import { clearWorkspaceModuleCache } from "./workspace-modules";

function mockModules(
  map: Record<string, boolean>,
  configs?: Record<string, Record<string, unknown> | null>
) {
  vi.spyOn(prisma.workspaceModule, "findUnique").mockImplementation(((args: {
    where: { workspaceId_moduleKey: { moduleKey: string } };
  }) => {
    const key = args.where.workspaceId_moduleKey.moduleKey;
    if (key in map || (configs && key in configs)) {
      return Promise.resolve({
        enabled: map[key] ?? false,
        config: configs?.[key] ?? null,
      } as never);
    }
    return Promise.resolve(null as never);
  }) as never);
}

describe("Доступ к 3 независимым продуктам и подмодулям (product-access)", () => {
  beforeEach(() => {
    clearWorkspaceModuleCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("клиент купил только CRM → авторедирект в /crm", async () => {
    mockModules({
      crm_core: true,
      ai_consultant: false,
      sales_ai_audit: false,
      team_management: false,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("only_crm");
    expect(access.sales.enabled).toBe(true);
    expect(access.sales.crm).toBe(true);
    expect(access.sales.aiSeller).toBe(false);
    expect(access.sales.salesAudit).toBe(false);
    expect(access.team.enabled).toBe(false);
    expect(access.ads.enabled).toBe(false);
    expect(getSingleProductHref(access, "admin")).toBe("/crm");
  });

  it("CRM + Контроль продаж без AI-продавца", async () => {
    mockModules({
      crm_core: true,
      ai_consultant: false,
      sales_ai_audit: true,
      team_management: false,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("crm_and_audit");
    expect(access.sales.enabled).toBe(true);
    expect(access.sales.crm).toBe(true);
    expect(access.sales.aiSeller).toBe(false);
    expect(access.sales.salesAudit).toBe(true);
    expect(getDefaultSalesHref(access)).toBe("/crm");
    expect(getSingleProductHref(access, "manager")).toBe("/crm");
  });

  it("только Контроль продаж поверх внешней CRM → /crm/audit", async () => {
    mockModules({
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: true,
      team_management: false,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("only_audit");
    expect(access.sales.enabled).toBe(true);
    expect(getDefaultSalesHref(access)).toBe("/crm/audit");
    expect(getSingleProductHref(access, "admin")).toBe("/crm/audit");
  });

  it("только Управление командой → /crm/digests (а для viewer скрыто)", async () => {
    mockModules({
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: false,
      team_management: true,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("only_team");
    expect(getSingleProductHref(access, "admin")).toBe("/crm/digests");
    expect(getSingleProductHref(access, "manager")).toBe("/crm/digests");
    expect(getSingleProductHref(access, "viewer")).toBeNull();
    expect(getActiveProductEntries(access, "viewer")).toEqual([]);
  });

  it("только Пульт рекламы → /ads", async () => {
    mockModules({
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: false,
      team_management: false,
      ads_control: true,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("only_ads");
    expect(getSingleProductHref(access, "admin")).toBe("/ads");
  });

  it("только Сквозная аналитика и Meta CAPI → /analytics", async () => {
    mockModules({
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: false,
      team_management: false,
      ads_control: false,
      capi_analytics: true,
    });

    const access = await getWorkspaceProductAccess("only_analytics");
    expect(access.analytics.enabled).toBe(true);
    expect(getSingleProductHref(access, "admin")).toBe("/analytics");
  });

  it("только AI-репутация → /reputation (не включает Отдел продаж)", async () => {
    mockModules({
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: false,
      ai_reputation: true,
      team_management: false,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("only_reputation");
    expect(access.reputation.enabled).toBe(true);
    expect(access.sales.enabled).toBe(false);
    expect(getDefaultSalesHref(access)).toBeNull();
    expect(getSingleProductHref(access, "admin")).toBe("/reputation");
  });

  it("только AI-анализ аудио → /audio (не включает Отдел продаж)", async () => {
    mockModules({
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: false,
      ai_reputation: false,
      ai_audio_analysis: true,
      team_management: false,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("only_audio");
    expect(access.audio.enabled).toBe(true);
    expect(access.sales.enabled).toBe(false);
    expect(getSingleProductHref(access, "admin")).toBe("/audio");
  });

  it("если куплено 2+ продукта → показывается Хаб (getSingleProductHref === null)", async () => {
    mockModules({
      crm_core: true,
      ai_consultant: true,
      sales_ai_audit: true,
      ai_reputation: true,
      ai_audio_analysis: true,
      team_management: true,
      ads_control: true,
      capi_analytics: true,
    });

    const access = await getWorkspaceProductAccess("all_products");
    expect(getActiveProductEntries(access, "admin").length).toBe(6);
    expect(getSingleProductHref(access, "admin")).toBeNull();
  });

  it("автопостинг включается по AUTOPOST_PUBLIC_URL и попадает в хаб", async () => {
    vi.stubEnv("AUTOPOST_PUBLIC_URL", "https://post.maydi.net/");
    mockModules({
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: false,
      ai_reputation: false,
      ai_audio_analysis: false,
      team_management: false,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("with_autopost");
    expect(access.autopost).toEqual({
      enabled: true,
      url: "https://post.maydi.net",
    });
    expect(getActiveProductEntries(access, "admin")).toEqual([
      { key: "autopost", href: "https://post.maydi.net" },
    ]);
  });

  it("config.url переопределяет AUTOPOST_PUBLIC_URL, а небезопасный URL отклоняется", async () => {
    vi.stubEnv("AUTOPOST_PUBLIC_URL", "https://post.maydi.net");
    mockModules(
      { autopost: true },
      { autopost: { url: "https://post.client.kz/" } }
    );

    const okAccess = await getWorkspaceProductAccess("autopost_custom");
    expect(okAccess.autopost).toEqual({
      enabled: true,
      url: "https://post.client.kz",
    });

    clearWorkspaceModuleCache();
    mockModules(
      { autopost: true },
      { autopost: { url: "javascript:alert(1)" } }
    );
    const safeAccess = await getWorkspaceProductAccess("autopost_unsafe");
    expect(safeAccess.autopost).toEqual({
      enabled: true,
      url: "https://post.maydi.net",
    });
  });

  it("если модуль autopost выключен в БД — остаётся выключенным даже при AUTOPOST_PUBLIC_URL", async () => {
    vi.stubEnv("AUTOPOST_PUBLIC_URL", "https://post.maydi.net");
    mockModules({
      autopost: false,
      crm_core: false,
      ai_consultant: false,
      sales_ai_audit: false,
      ai_reputation: false,
      ai_audio_analysis: false,
      team_management: false,
      ads_control: false,
      capi_analytics: false,
    });

    const access = await getWorkspaceProductAccess("autopost_off");
    expect(access.autopost.enabled).toBe(false);
    expect(getActiveProductEntries(access, "admin")).toEqual([]);
  });
});
