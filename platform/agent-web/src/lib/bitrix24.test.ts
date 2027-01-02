import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as POST_BITRIX_RECONCILE } from "@/app/api/admin/bitrix/reconcile/route";
import { GET as GET_BITRIX_STATUS } from "@/app/api/admin/bitrix/status/route";
import { POST as POST_BITRIX_WEBHOOK } from "@/app/api/webhooks/bitrix/route";
import { isBitrixReadonlyConversation } from "./bitrix24";
import { AGENT_ADMIN_COOKIE, createPasswordSessionToken } from "./password-auth";
import { prisma } from "./prisma";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("Интеграция с Битрикс24", () => {
  const prevEnv: Record<string, string | undefined> = {};
  let adminCookie = "";

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of [
      "AGENT_ADMIN_EMAIL",
      "AGENT_ADMIN_PASSWORD",
      "AGENT_ADMIN_SESSION_SECRET",
      "BITRIX24_ENABLED",
      "BITRIX24_WEBHOOK_URL",
      "BITRIX24_WEBHOOK_SECRET",
      "BITRIX24_PORTAL_URL",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.AGENT_ADMIN_EMAIL = "admin@test.kz";
    process.env.AGENT_ADMIN_PASSWORD = "strong-password";
    process.env.AGENT_ADMIN_SESSION_SECRET = "session-secret-123";
    process.env.BITRIX24_ENABLED = "true";
    process.env.BITRIX24_WEBHOOK_URL = "https://portal.bitrix24.kz/rest/1/SUPER_SECRET_HOOK/";
    process.env.BITRIX24_WEBHOOK_SECRET = "bitrix-hook-secret";
    const token = createPasswordSessionToken("admin@test.kz");
    adminCookie = `${AGENT_ADMIN_COOKIE}=${token}`;
    vi.spyOn(prisma.tenantUser, "findFirst").mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("read-only защита для channel=bitrix24 и роутов reply/mode/test-message", () => {
    expect(isBitrixReadonlyConversation({ channel: "bitrix24" })).toBe(true);
    expect(isBitrixReadonlyConversation({ channel: "telegram", readOnly: true })).toBe(true);
    expect(isBitrixReadonlyConversation({ channel: "telegram", readOnly: false })).toBe(false);

    const root = path.join(__dirname, "..", "app", "api", "admin", "conversations", "[id]");
    const reply = readFileSync(path.join(root, "reply", "route.ts"), "utf8");
    const mode = readFileSync(path.join(root, "route.ts"), "utf8");
    const testMessage = readFileSync(path.join(root, "test-message", "route.ts"), "utf8");
    for (const src of [reply, mode, testMessage]) {
      expect(src).toContain("isBitrixReadonlyConversation");
      expect(src).toContain("409");
    }
  });

  it("GET /api/admin/bitrix/status не утекает секретный URL вебхука", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.bitrixSyncState, "findUnique").mockResolvedValue(null);
    vi.spyOn(prisma.agentMessage, "count").mockResolvedValue(7);
    vi.spyOn(prisma.bitrixUser, "findMany").mockResolvedValue([
      { bitrixUserId: "1", name: "Алия" },
    ] as never);

    const res = await GET_BITRIX_STATUS(
      new Request("http://localhost/api/admin/bitrix/status", {
        headers: { cookie: adminCookie },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).not.toContain("SUPER_SECRET_HOOK");
    const json = JSON.parse(body) as {
      enabled: boolean;
      portalUrl: string;
      hasWebhookUrl: boolean;
      messages24h: number;
    };
    expect(json.enabled).toBe(true);
    expect(json.portalUrl).toBe("https://portal.bitrix24.kz");
    expect(json.hasWebhookUrl).toBe(true);
    expect(json.messages24h).toBe(7);
  });

  it("POST /api/admin/bitrix/reconcile синхронизирует сотрудников и фиксирует last_reconcile", async () => {
    const upsertState = vi
      .spyOn(prisma.bitrixSyncState, "upsert")
      .mockResolvedValue({} as never);
    const upsertUser = vi
      .spyOn(prisma.bitrixUser, "upsert")
      .mockResolvedValue({} as never);

    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: [{ ID: "12", NAME: "Тимур", LAST_NAME: "Ахметов", EMAIL: "timur@test.kz" }],
          }),
          { status: 200 }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: [{ ID: "101" }, { ID: "102" }] }), {
          status: 200,
        })
      );

    const res = await POST_BITRIX_RECONCILE(
      new Request("http://localhost/api/admin/bitrix/reconcile", {
        method: "POST",
        headers: { cookie: adminCookie },
      })
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      usersSynced: number;
      dealsCount: number;
    };
    expect(json.ok).toBe(true);
    expect(json.usersSynced).toBe(1);
    expect(json.dealsCount).toBe(2);
    expect(upsertUser).toHaveBeenCalledTimes(1);
    expect(upsertState).toHaveBeenCalled();
  });

  it("POST /api/webhooks/bitrix fail-closed защищён и записывает last_webhook", async () => {
    delete process.env.BITRIX24_WEBHOOK_SECRET;
    const r503 = await POST_BITRIX_WEBHOOK(
      new Request("http://localhost/api/webhooks/bitrix", { method: "POST", body: "{}" })
    );
    expect(r503.status).toBe(503);

    process.env.BITRIX24_WEBHOOK_SECRET = "bitrix-hook-secret";
    const r401 = await POST_BITRIX_WEBHOOK(
      new Request("http://localhost/api/webhooks/bitrix", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Bitrix-Webhook-Secret": "bad" },
        body: JSON.stringify({ event: "ONCRMDEALADD" }),
      })
    );
    expect(r401.status).toBe(401);

    const upsertState = vi
      .spyOn(prisma.bitrixSyncState, "upsert")
      .mockResolvedValue({} as never);
    const r200 = await POST_BITRIX_WEBHOOK(
      new Request("http://localhost/api/webhooks/bitrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "ONCRMDEALADD",
          auth: {
            application_token: "bitrix-hook-secret",
            domain: "portal.bitrix24.kz",
          },
        }),
      })
    );
    expect(r200.status).toBe(200);
    expect(upsertState).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "last_webhook" },
      })
    );
  });

  it("ошибка fetch с URL вебхука не утекает секрет в ответ reconcile", async () => {
    vi.spyOn(prisma.bitrixSyncState, "upsert").mockResolvedValue({} as never);
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(
      new Error("request to https://portal.bitrix24.kz/rest/1/SUPER_SECRET_HOOK/user.get.json failed")
    );

    const res = await POST_BITRIX_RECONCILE(
      new Request("http://localhost/api/admin/bitrix/reconcile", {
        method: "POST",
        headers: { cookie: adminCookie },
      })
    );
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).not.toContain("SUPER_SECRET_HOOK");
    expect(body).toContain("[redacted]");
  });
});
