import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PUT } from "@/app/api/admin/workspace-modules/route";
import { sendEventToCoolTraffic } from "./cool-traffic-client";
import { AGENT_ADMIN_COOKIE, createPasswordSessionToken } from "./password-auth";
import { prisma } from "./prisma";
import {
  clearWorkspaceModuleCache,
  setWorkspaceModuleEnabled,
} from "./workspace-modules";

describe("Platform Admin RBAC и аудит для /api/admin/workspace-modules", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of [
      "AGENT_ADMIN_EMAIL",
      "AGENT_ADMIN_PASSWORD",
      "AGENT_ADMIN_SESSION_SECRET",
      "SUPERADMIN_EMAILS",
      "PLATFORM_ADMIN_API_KEY",
      "COOL_TRAFFIC_URL",
      "COOL_TRAFFIC_ENABLED",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.AGENT_ADMIN_EMAIL = "tenant@client.ru";
    process.env.AGENT_ADMIN_PASSWORD = "tenant-password-123";
    process.env.AGENT_ADMIN_SESSION_SECRET = "test-session-secret-123456";
    process.env.SUPERADMIN_EMAILS = "platform@company.ru";
    process.env.PLATFORM_ADMIN_API_KEY = "super-secret-platform-key";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("обычный владелец тенанта получает 403 на GET и PUT /api/admin/workspace-modules", async () => {
    const tenantToken = createPasswordSessionToken("tenant@client.ru");
    expect(tenantToken).toBeTruthy();

    const getReq = new Request("http://localhost/api/admin/workspace-modules?workspaceId=default", {
      headers: { cookie: `${AGENT_ADMIN_COOKIE}=${tenantToken}` },
    });
    const getRes = await GET(getReq);
    expect(getRes.status).toBe(403);

    const putReq = new Request("http://localhost/api/admin/workspace-modules", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        cookie: `${AGENT_ADMIN_COOKIE}=${tenantToken}`,
      },
      body: JSON.stringify({
        workspaceId: "default",
        moduleKey: "cool_traffic_bridge",
        enabled: false,
      }),
    });
    const putRes = await PUT(putReq);
    expect(putRes.status).toBe(403);
  });

  it("Platform Admin (по SUPERADMIN_EMAILS и X-Platform-Admin-Key) видит, переключает модули и пишет аудит-лог", async () => {
    vi.spyOn(prisma.workspaceModule, "findMany").mockResolvedValue([]);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
    } as never);
    vi.spyOn(prisma.workspaceModule, "upsert").mockResolvedValue({
      workspaceId: "dental_msk",
      moduleKey: "cool_traffic_bridge",
      enabled: false,
      config: { project_id: "dental_msk" },
      updatedAt: new Date("2026-12-21T03:00:00Z"),
    } as never);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    process.env.AGENT_ADMIN_EMAIL = "platform@company.ru";
    const superToken = createPasswordSessionToken("platform@company.ru");
    const getRes = await GET(
      new Request("http://localhost/api/admin/workspace-modules?workspaceId=dental_msk", {
        headers: { cookie: `${AGENT_ADMIN_COOKIE}=${superToken}` },
      })
    );
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { modules: Array<{ moduleKey: string }> };
    expect(getBody.modules.some((m) => m.moduleKey === "cool_traffic_bridge")).toBe(true);

    const putRes = await PUT(
      new Request("http://localhost/api/admin/workspace-modules", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Platform-Admin-Key": "super-secret-platform-key",
        },
        body: JSON.stringify({
          workspaceId: "dental_msk",
          moduleKey: "cool_traffic_bridge",
          enabled: false,
          config: { project_id: "dental_msk" },
        }),
      })
    );
    expect(putRes.status).toBe(200);

    // Проверяем аудит-лог
    expect(infoSpy).toHaveBeenCalledWith(
      "[audit][workspace-module]",
      expect.stringContaining('"actor":"platform-api-key"')
    );
    expect(infoSpy).toHaveBeenCalledWith(
      "[audit][workspace-module]",
      expect.stringContaining('"prevEnabled":true,"nextEnabled":false')
    );
  });

  it("выключение cool_traffic_bridge мгновенно останавливает отправку событий в cool-traffic-mvp", async () => {
    process.env.COOL_TRAFFIC_URL = "http://cool-traffic:8000";
    process.env.COOL_TRAFFIC_ENABLED = "true";

    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
    } as never);
    vi.spyOn(prisma.workspaceModule, "upsert").mockResolvedValue({
      workspaceId: "dental_msk",
      moduleKey: "cool_traffic_bridge",
      enabled: false,
      config: null,
      updatedAt: new Date("2026-12-21T03:05:00Z"),
    } as never);
    vi.spyOn(console, "info").mockImplementation(() => {});

    await setWorkspaceModuleEnabled({
      workspaceId: "dental_msk",
      moduleKey: "cool_traffic_bridge",
      enabled: false,
      actor: "platform@company.ru",
    });

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEventToCoolTraffic({
      event_id: "wa:wamid.stopped",
      project_id: "dental_msk",
      source: "whatsapp",
      event_type: "inbound_message",
      platform_user_id: "77011234567",
      timestamp: "2026-12-21T03:05:01Z",
    });

    expect(res).toEqual({ ok: true, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
