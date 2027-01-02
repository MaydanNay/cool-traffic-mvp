import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockQueryRaw } = vi.hoisted(() => ({
  mockQueryRaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
  },
}));

import { GET } from "./route";

describe("GET /api/health", () => {
  beforeEach(() => {
    mockQueryRaw.mockReset();
  });

  it("возвращает 200 при доступной БД", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ "?column?": 1 }]);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, db: "ok" });
  });

  it("возвращает 503 без утечки текста ошибки при сбое БД", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockQueryRaw.mockRejectedValueOnce(new Error("password authentication failed for postgres://secret"));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({ ok: false, db: "error" });
    expect(JSON.stringify(body)).not.toMatch(/secret|password|postgres/i);
    errorSpy.mockRestore();
  });
});
