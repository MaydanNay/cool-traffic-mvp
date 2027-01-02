import { describe, expect, it } from "vitest";
import { CATALOG_COPY } from "./catalog-copy";
import { SERVICE_CATALOG } from "./service-catalog";

describe("Краткие тексты каталога", () => {
  it("есть у каждого решения и ни у чего лишнего", () => {
    expect(Object.keys(CATALOG_COPY).sort()).toEqual(SERVICE_CATALOG.map((i) => i.id).sort());
  });

  it("остаются краткими", () => {
    for (const copy of Object.values(CATALOG_COPY)) {
      expect(copy.title.length, copy.title).toBeLessThanOrEqual(30);
      expect(copy.subtitle.length, copy.subtitle).toBeLessThanOrEqual(50);
      expect(copy.outcome.length, copy.outcome).toBeLessThanOrEqual(65);
      for (const line of [...copy.steps, ...copy.features, ...copy.needs]) {
        expect(line.length, line).toBeLessThanOrEqual(45);
      }
    }
  });
});
