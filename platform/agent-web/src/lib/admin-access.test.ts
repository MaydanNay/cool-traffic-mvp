import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAdminTelegramIds,
  getAdminTelegramUsernames,
  isAdminTelegramUser,
} from "./admin-access";

describe("admin-access", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("parses ids and usernames", () => {
    vi.stubEnv("CRM_ADMIN_TELEGRAM_IDS", "1, 42");
    vi.stubEnv("CRM_ADMIN_TELEGRAM_USERNAMES", "@Admin, maydanmr");
    expect([...getAdminTelegramIds()]).toEqual([1, 42]);
    expect([...getAdminTelegramUsernames()]).toEqual(["admin", "maydanmr"]);
  });

  it("allows user by id or username", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("CRM_ADMIN_TELEGRAM_IDS", "99");
    vi.stubEnv("CRM_ADMIN_TELEGRAM_USERNAMES", "nadira_batyrbaeva");

    expect(isAdminTelegramUser({ id: 99 })).toBe(true);
    expect(isAdminTelegramUser({ id: 1, username: "Nadira_Batyrbaeva" })).toBe(true);
    expect(isAdminTelegramUser({ id: 1, username: "other" })).toBe(false);
  });
});
