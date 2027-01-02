import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as GET_OVERVIEW } from "@/app/api/ads/overview/route";
import { POST as POST_ONBOARDING } from "@/app/api/ads/onboarding/route";
import { POST as POST_RUN } from "@/app/api/ads/run/route";
import { GET as GET_EXPORT } from "@/app/api/ads/playbooks/export/route";
import * as crmAuth from "@/lib/crm-auth";

describe("Пульт управления рекламой (/api/ads/*)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("RBAC: роль viewer не может запускать задачи /api/ads/run (403)", async () => {
    vi.spyOn(crmAuth, "authorizeCrmFromRequest").mockResolvedValue({
      ok: true,
      actor: {
        email: "viewer@test.local",
        role: "viewer",
        workspaceId: "ws_1",
        isSuperAdmin: false,
      },
    } as never);

    const res = await POST_RUN(
      new Request("http://localhost/api/ads/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job: "playbooks" }),
      })
    );
    expect(res.status).toBe(403);
  });

  it("изоляция по workspaceId и проброс apiError при 401 от cool-traffic-mvp", async () => {
    vi.spyOn(crmAuth, "authorizeCrmFromRequest").mockResolvedValue({
      ok: true,
      actor: {
        email: "mgr@test.local",
        role: "manager",
        workspaceId: "ws_beta",
        isSuperAdmin: false,
      },
    } as never);

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        calledUrls.push(u);
        if (u.includes("/health")) {
          return new Response(JSON.stringify({ status: "ok", mock_mode: true }), { status: 200 });
        }
        if (u.includes("/projects")) {
          return new Response(JSON.stringify({ detail: "Invalid X-API-Key" }), { status: 401 });
        }
        return new Response(JSON.stringify({ count: 0, items: [] }), { status: 200 });
      })
    );

    const res = await GET_OVERVIEW(new Request("http://localhost/api/ads/overview"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      reachable: boolean;
      apiError: string | null;
    };
    expect(body.reachable).toBe(true);
    expect(body.apiError).toContain("Invalid X-API-Key");
    expect(calledUrls.some((u) => u.includes("/playbooks?limit=50&workspace_id=ws_beta"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("/projects?workspace_id=ws_beta"))).toBe(true);
  });

  it("run capi-sync прокидывает workspace_id для не-default пространства", async () => {
    vi.spyOn(crmAuth, "authorizeCrmFromRequest").mockResolvedValue({
      ok: true,
      actor: {
        email: "mgr@test.local",
        role: "manager",
        workspaceId: "ws_beta",
        isSuperAdmin: false,
      },
    } as never);

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        calledUrls.push(String(url));
        return new Response(JSON.stringify({ status: "ok", result: { projects: {} } }), { status: 200 });
      })
    );

    const res = await POST_RUN(
      new Request("http://localhost/api/ads/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job: "capi-sync" }),
      })
    );
    expect(res.status).toBe(200);
    expect(calledUrls[0]).toContain("/run/capi-sync?workspace_id=ws_beta");
  });

  it("onboarding валидирует client_name, запрещает viewer и фильтрует лишние поля", async () => {
    vi.spyOn(crmAuth, "authorizeCrmFromRequest").mockResolvedValueOnce({
      ok: true,
      actor: {
        email: "viewer@test.local",
        role: "viewer",
        workspaceId: "ws_1",
        isSuperAdmin: false,
      },
    } as never);

    const viewerRes = await POST_ONBOARDING(
      new Request("http://localhost/api/ads/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_name: "Test" }),
      })
    );
    expect(viewerRes.status).toBe(403);

    vi.spyOn(crmAuth, "authorizeCrmFromRequest").mockResolvedValue({
      ok: true,
      actor: {
        email: "mgr@test.local",
        role: "manager",
        workspaceId: "ws_1",
        isSuperAdmin: false,
      },
    } as never);

    const emptyRes = await POST_ONBOARDING(
      new Request("http://localhost/api/ads/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_name: "   " }),
      })
    );
    expect(emptyRes.status).toBe(400);

    let sentBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        sentBody = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ status: "ok", project_id: "smile" }), { status: 200 });
      })
    );

    const okRes = await POST_ONBOARDING(
      new Request("http://localhost/api/ads/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: "ws_1",
          extraField: "hack",
          client_name: "  Стоматология Улыбка  ",
          project_id: "smile",
          crm_type: "invalid_crm",
          budget_monthly: 150000,
        }),
      })
    );
    expect(okRes.status).toBe(200);
    expect(sentBody).toEqual({
      client_name: "Стоматология Улыбка",
      project_id: "smile",
      crm_type: "none",
      budget_monthly: 150000,
    });
  });

  it("экспорт /api/ads/playbooks/export прокидывает workspace_id", async () => {
    vi.spyOn(crmAuth, "authorizeCrmFromRequest").mockResolvedValue({
      ok: true,
      actor: {
        email: "mgr@test.local",
        role: "manager",
        workspaceId: "ws_alpha",
        isSuperAdmin: false,
      },
    } as never);

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        calledUrls.push(String(url));
        return new Response("project_id,ad_id\ndental,1\n", { status: 200 });
      })
    );

    const res = await GET_EXPORT(
      new Request("http://localhost/api/ads/playbooks/export?format=csv")
    );
    expect(res.status).toBe(200);
    expect(calledUrls[0]).toContain("workspace_id=ws_alpha");
    expect(calledUrls[0]).toContain("format=csv");
  });
});
