import { describe, expect, it } from "vitest";
import { KNOWN_WORKSPACE_MODULES } from "@/lib/workspace-modules";
import {
  getIntegrationById,
  getIntegrationsByCategory,
  getIntegrationsForProduct,
  INTEGRATION_REGISTRY,
} from "./registry";

describe("Единый реестр интеграций (integrations/registry)", () => {
  it("содержит уникальные id и moduleKey, синхронизированные с KNOWN_WORKSPACE_MODULES", () => {
    const ids = new Set<string>();
    const keys = new Set<string>();
    const knownSet = new Set<string>(KNOWN_WORKSPACE_MODULES);

    for (const item of INTEGRATION_REGISTRY) {
      expect(ids.has(item.id)).toBe(false);
      expect(keys.has(item.moduleKey)).toBe(false);
      expect(knownSet.has(item.moduleKey)).toBe(true);
      ids.add(item.id);
      keys.add(item.moduleKey);
    }

    expect(getIntegrationById("bitrix24-sync")?.category).toBe("crm");
    expect(getIntegrationById("google-calendar-sync")?.category).toBe("google");
  });

  it("фильтрует интеграции по категориям и по всем 4 продуктам", () => {
    expect(getIntegrationsByCategory("meta").length).toBeGreaterThanOrEqual(4);
    expect(getIntegrationsByCategory("crm").map((i) => i.moduleKey)).toEqual([
      "amocrm_sync",
      "bitrix24_sync",
    ]);
    expect(getIntegrationsByCategory("web").length).toBe(1);

    expect(getIntegrationsForProduct("sales").length).toBeGreaterThan(0);
    expect(getIntegrationsForProduct("team").map((i) => i.moduleKey)).toContain(
      "telegram_task_tracker"
    );
    expect(getIntegrationsForProduct("ads").map((i) => i.moduleKey)).toContain(
      "cool_traffic_bridge"
    );
    expect(getIntegrationsForProduct("analytics").map((i) => i.moduleKey)).toContain(
      "capi_sync"
    );
  });
});
