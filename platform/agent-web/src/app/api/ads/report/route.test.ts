import { beforeEach, describe, expect, it, vi } from "vitest";

const callCoolTrafficApi = vi.fn();
vi.mock("@/lib/cool-traffic-proxy", () => ({ callCoolTrafficApi: (...args: unknown[]) => callCoolTrafficApi(...args) }));
vi.mock("@/lib/crm-auth", () => ({
  authorizeCrmFromRequest: async () => ({ ok: true, actor: { workspaceId: "clinic", role: "viewer" } }),
}));

import { GET } from "./route";

const get = (query: string) => GET(new Request(`http://localhost/api/ads/report?${query}`));

describe("GET /api/ads/report", () => {
  beforeEach(() => callCoolTrafficApi.mockReset().mockResolvedValue({ ok: true, status: 200, data: {} }));

  it("объясняет неверную дату и не тревожит сервис", async () => {
    const res = await get("date_from=xx");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("Дата");
    expect(callCoolTrafficApi).not.toHaveBeenCalled();
  });

  it("берёт workspace из сессии, а не из адреса", async () => {
    await get("workspaceId=other&workspace_id=other&date_from=2026-12-01");
    for (const [path] of callCoolTrafficApi.mock.calls) {
      expect(path).toContain("workspace_id=clinic");
      expect(path).not.toContain("other");
    }
    expect(callCoolTrafficApi).toHaveBeenCalledTimes(2);
  });
});
