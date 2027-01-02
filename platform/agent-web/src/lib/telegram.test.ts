import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  buildInitDataForTests,
  isInitDataFresh,
  parseTelegramUser,
  validateTelegramInitData,
} from "./telegram";

const BOT_TOKEN = "123456:ABC-DEF";

describe("telegram initData", () => {
  const nowSec = Math.floor(Date.now() / 1000);

  it("parses user from initData", () => {
    const initData = buildInitDataForTests(BOT_TOKEN, {
      user: JSON.stringify({ id: 42, first_name: "Иван", username: "ivan" }),
      auth_date: String(nowSec),
    });

    expect(parseTelegramUser(initData)).toEqual({
      id: 42,
      first_name: "Иван",
      username: "ivan",
    });
  });

  it("validates fresh signed initData", () => {
    const initData = buildInitDataForTests(BOT_TOKEN, {
      user: JSON.stringify({ id: 1, first_name: "Test" }),
      auth_date: String(nowSec),
    });

    expect(validateTelegramInitData(initData, BOT_TOKEN)).toBe(true);
  });

  it("rejects expired initData", () => {
    const initData = buildInitDataForTests(BOT_TOKEN, {
      user: JSON.stringify({ id: 1 }),
      auth_date: String(nowSec - 86_401),
    });

    expect(isInitDataFresh(initData)).toBe(false);
    expect(validateTelegramInitData(initData, BOT_TOKEN)).toBe(false);
  });

  it("rejects tampered hash", () => {
    const initData = buildInitDataForTests(BOT_TOKEN, {
      user: JSON.stringify({ id: 1 }),
      auth_date: String(nowSec),
    });

    expect(validateTelegramInitData(`${initData}x`, BOT_TOKEN)).toBe(false);
  });
});
