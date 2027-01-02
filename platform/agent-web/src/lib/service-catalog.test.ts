import { describe, expect, it } from "vitest";
import {
  CATALOG_INTEGRATIONS,
  INTEGRATION_GROUPS,
  getServiceIntegrations,
} from "./catalog-integrations";
import { CATALOG_CATEGORIES, CATALOG_GROUPS, SERVICE_CATALOG } from "./service-catalog";

describe("Витрина каталога", () => {
  it("показывает каждое решение ровно в одной группе", () => {
    const grouped = CATALOG_GROUPS.flatMap((group) => group.categories);
    const known = CATALOG_CATEGORIES.map((cat) => cat.id).filter((id) => id !== "all");
    expect([...grouped].sort()).toEqual([...known].sort());
    for (const item of SERVICE_CATALOG) expect(grouped).toContain(item.category);
  });

  it("у каждого решения есть уникальные валидные интеграции", () => {
    const groupIds = new Set(INTEGRATION_GROUPS.map((g) => g.id));
    const usedIds = new Set<string>();

    for (const integration of CATALOG_INTEGRATIONS) {
      expect(groupIds.has(integration.group)).toBe(true);
    }

    for (const item of SERVICE_CATALOG) {
      const integrations = getServiceIntegrations(item.id);
      expect(integrations.length, item.id).toBeGreaterThanOrEqual(1);
      const ids = integrations.map((i) => i.id);
      expect(new Set(ids).size, item.id).toBe(ids.length);
      for (const id of ids) usedIds.add(id);
    }

    for (const integration of CATALOG_INTEGRATIONS) {
      expect(usedIds.has(integration.id), integration.id).toBe(true);
    }
  });
});
