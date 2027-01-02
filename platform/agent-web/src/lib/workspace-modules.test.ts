import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendEventToCoolTraffic } from "./cool-traffic-client";
import { prisma } from "./prisma";
import {
  clearWorkspaceModuleCache,
  isWorkspaceModuleEnabled,
  normalizeModuleKey,
  normalizeWorkspaceId,
  setWorkspaceModuleEnabled,
} from "./workspace-modules";

describe("WorkspaceModule per-tenant тумблеры", () => {
  beforeEach(() => {
    clearWorkspaceModuleCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("валидирует workspaceId и moduleKey", () => {
    expect(normalizeWorkspaceId("")).toBe("default");
    expect(normalizeWorkspaceId("dental_msk")).toBe("dental_msk");
    expect(() => normalizeWorkspaceId("../bad")).toThrow();

    expect(normalizeModuleKey("Cool_Traffic_Bridge")).toBe("cool_traffic_bridge");
    expect(() => normalizeModuleKey("bad-key!")).toThrow();
  });

  it("возвращает fallback, если записи нет в БД или БД недоступна", async () => {
    const findSpy = vi
      .spyOn(prisma.workspaceModule, "findUnique")
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("db down"));

    expect(
      await isWorkspaceModuleEnabled("tenant_1", "cool_traffic_bridge", { fallback: true })
    ).toBe(true);
    expect(
      await isWorkspaceModuleEnabled("tenant_1", "cool_traffic_bridge", { fallback: false })
    ).toBe(false);
    expect(findSpy).toHaveBeenCalledTimes(2);
  });

  it("кеширует результат и обновляет кеш при setWorkspaceModuleEnabled", async () => {
    const findSpy = vi
      .spyOn(prisma.workspaceModule, "findUnique")
      .mockResolvedValue({ enabled: true, config: null } as never);

    expect(await isWorkspaceModuleEnabled("tenant_2", "cool_traffic_bridge")).toBe(true);
    expect(await isWorkspaceModuleEnabled("tenant_2", "cool_traffic_bridge")).toBe(true);
    expect(findSpy).toHaveBeenCalledTimes(1);

    const upsertSpy = vi
      .spyOn(prisma.workspaceModule, "upsert")
      .mockResolvedValue({
        workspaceId: "tenant_2",
        moduleKey: "cool_traffic_bridge",
        enabled: false,
        config: null,
        updatedAt: new Date("2026-12-21T00:00:00Z"),
      } as never);

    const updated = await setWorkspaceModuleEnabled({
      workspaceId: "tenant_2",
      moduleKey: "cool_traffic_bridge",
      enabled: false,
    });
    expect(updated.enabled).toBe(false);
    expect(upsertSpy).toHaveBeenCalledTimes(1);

    // После upsert кеш обновлён — повторный запрос в БД не уходит (1 findUnique в тесте + 1 внутри setWorkspaceModuleEnabled)
    expect(await isWorkspaceModuleEnabled("tenant_2", "cool_traffic_bridge")).toBe(false);
    expect(findSpy).toHaveBeenCalledTimes(2);
  });

  it("per-tenant WorkspaceModule=false отключает мост даже при COOL_TRAFFIC_ENABLED=true", async () => {
    const prevUrl = process.env.COOL_TRAFFIC_URL;
    const prevEnabled = process.env.COOL_TRAFFIC_ENABLED;
    process.env.COOL_TRAFFIC_URL = "http://cool-traffic:8000";
    process.env.COOL_TRAFFIC_ENABLED = "true";

    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: false,
      config: null,
    } as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    try {
      const res = await sendEventToCoolTraffic({
        event_id: "wa:wamid.disabled",
        project_id: "tenant_off",
        source: "whatsapp",
        event_type: "inbound_message",
        platform_user_id: "77011234567",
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
