import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { findMember } = vi.hoisted(() => ({ findMember: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { tenantUser: { findFirst: findMember } } }));

import { authorizeConsole, type ConsoleNeed } from "@/lib/console-auth";
import {
  AGENT_ADMIN_COOKIE,
  createPasswordSessionToken,
  createTelegramSessionToken,
} from "@/lib/password-auth";
import { menuRole } from "@/lib/product-access";

const NEEDS: ConsoleNeed[] = ["read", "write", "configure"];
const request = (token?: string | null) =>
  new Request("https://example.com/api/admin/x", {
    headers: token ? { cookie: `${AGENT_ADMIN_COOKIE}=${token}` } : {},
  });
const statuses = (token?: string | null) =>
  Promise.all(
    NEEDS.map(async (need) => {
      const auth = await authorizeConsole(request(token), need);
      return auth.ok ? 200 : auth.status;
    })
  );
const member = (role: string, workspaceId = "default") =>
  findMember.mockResolvedValue({ id: "u1", role, workspaceId });

describe("доступ к /api/admin", () => {
  beforeEach(() => {
    vi.stubEnv("AGENT_ADMIN_EMAIL", "owner@example.com");
    vi.stubEnv("AGENT_ADMIN_PASSWORD", "test-password");
    vi.stubEnv("AGENT_ADMIN_SESSION_SECRET", "test-session-secret-123");
    vi.stubEnv("SUPERADMIN_EMAILS", "");
    findMember.mockReset().mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("без входа 401 и без запроса в БД", async () => {
    expect(await statuses()).toEqual([401, 401, 401]);
    expect(findMember).not.toHaveBeenCalled();
  });

  it("владелец сервера по паролю и через Telegram может всё", async () => {
    expect(await statuses(createPasswordSessionToken("owner@example.com"))).toEqual([200, 200, 200]);
    expect(await statuses(createTelegramSessionToken())).toEqual([200, 200, 200]);
  });

  it.each([
    ["admin", "default", [200, 200, 200]],
    ["manager", "default", [200, 200, 403]],
    ["viewer", "default", [200, 403, 403]],
    ["admin", "other", [200, 200, 403]],
    ["viewer", "other", [200, 403, 403]],
  ])("роль %s в %s", async (role, workspaceId, expected) => {
    member(role, workspaceId);
    const token = createTelegramSessionToken();
    expect(await statuses(token)).toEqual(expected);
    const auth = await authorizeConsole(request(token), "read");
    expect(auth.ok && auth.actor.workspaceId).toBe(workspaceId);
  });

  it("сессия без участия в пространстве получает 403", async () => {
    vi.stubEnv("AGENT_ADMIN_EMAIL", "former@example.com");
    const token = createTelegramSessionToken();
    vi.stubEnv("AGENT_ADMIN_EMAIL", "owner@example.com");
    expect(await statuses(token)).toEqual([403, 403, 403]);
  });

  it("недоступная БД закрывает доступ, а не открывает", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    findMember.mockRejectedValue(new Error("db down"));
    expect(await statuses(createTelegramSessionToken())).toEqual([503, 503, 503]);
  });

  it("меню админа другого клиента без настроек сервера", () => {
    expect(menuRole({ role: "admin", workspaceId: "default" })).toBe("admin");
    expect(menuRole({ role: "admin", workspaceId: "other" })).toBe("manager");
    expect(menuRole({ role: "viewer", workspaceId: "other" })).toBe("viewer");
  });

  it("каждый маршрут /api/admin проверяет роль", () => {
    const root = path.join(process.cwd(), "src/app/api/admin");
    const open = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith("route.ts"))
      .filter(
        (file) =>
          !/authorizeConsole\(|authorizeCrmFromRequest\(|authorizePlatformAdminFromRequest\(/.test(
            readFileSync(path.join(root, file), "utf8")
          )
      )
      .sort();
    // Вход, выход и проверка самой сессии ролей не требуют
    expect(open).toEqual(
      ["login", "logout", "session", "telegram-login"].map((dir) => path.join(dir, "route.ts"))
    );
  });
});
