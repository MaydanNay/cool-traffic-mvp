import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "./proxy";

const get = (path: string) => proxy(new NextRequest(`https://traffic.example.kz${path}`));
afterEach(() => vi.unstubAllEnvs());

describe("Документы AI Pro School", () => {
  it("на сервере клиента закрыты, у нас открыты", () => {
    for (const path of ["/privacy", "/terms", "/data-deletion", "/data_deletion", "/data_deletion.html"]) {
      vi.stubEnv("CLIENT_BRAND_NAME", "Cool Traffic");
      expect(get(path).status).toBe(404);
      vi.stubEnv("CLIENT_BRAND_NAME", "");
      expect(get(path).status).toBe(200);
    }
  });

  it("запросы с чужого сайта по-прежнему отклоняются", () => {
    const request = new NextRequest("https://traffic.example.kz/api/ads/settings", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(proxy(request).status).toBe(403);
  });
});
