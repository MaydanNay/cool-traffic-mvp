import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => vi.fn());
vi.mock("@/lib/console-auth", () => ({ authorizeConsole: auth }));

import { POST as testChat } from "../telegram-test/route";
import { GET, POST } from "./route";

const call = vi.fn();
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const post = (body: unknown) =>
  new Request("http://x/api", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const good = {
  timezone: "Asia/Almaty",
  rnp_cron: "0 8 * * *",
  report_cron: "0 9 * * mon",
  alerts_interval_minutes: 60,
};

beforeEach(() => {
  auth.mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", call.mockReset());
});
afterEach(() => vi.unstubAllGlobals());

describe("Настройки сервиса рекламы", () => {
  it("закрыты без прав администратора сервера", async () => {
    auth.mockResolvedValue({ ok: false, status: 403, error: "нет" });
    for (const res of [
      await GET(new Request("http://x")),
      await POST(post(good)),
      await testChat(post({ chat_id: "1" })),
    ]) {
      expect(res.status).toBe(403);
    }
    expect(auth).toHaveBeenCalledWith(expect.anything(), "configure");
    expect(call).not.toHaveBeenCalled();
  });

  it("не пропускает неверные данные в сервис", async () => {
    for (const body of [
      "x",
      "null",
      { ...good, timezone: 1 },
      { ...good, alerts_interval_minutes: 0 },
      { ...good, alerts_interval_minutes: 1.5 },
    ]) {
      expect((await POST(post(body))).status).toBe(400);
    }
    expect((await testChat(post({ chat_id: " " }))).status).toBe(400);
    expect(call).not.toHaveBeenCalled();
  });

  it("сохраняет и передаёт пустой чат как null", async () => {
    call.mockResolvedValue(reply(200, good));
    expect((await POST(post({ ...good, telegram_default_chat_id: " " }))).status).toBe(200);
    expect(JSON.parse(call.mock.calls[0][1].body)).toEqual({ ...good, telegram_default_chat_id: null });
  });

  it("неверный ключ сервиса не выглядит как выход из кабинета", async () => {
    call.mockImplementation(async () => reply(401, { detail: "Invalid" }));
    const res = await GET(new Request("http://x"));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toContain("COOL_TRAFFIC_API_KEY");
  });

  it("объясняет ошибки словами, без адреса сервиса", async () => {
    call.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await (await POST(post(good))).json()).error).toBe(
      "Сервис рекламы не отвечает. Проверьте, что он запущен на сервере"
    );
    call.mockResolvedValueOnce(reply(422, { detail: [{ loc: ["body", "report_cron"], msg: "bad" }] }));
    expect((await (await POST(post(good))).json()).error).toBe(
      "Сервис рекламы не принял данные: report_cron"
    );
    call.mockResolvedValueOnce(reply(400, { detail: "Bad Request: chat not found" }));
    expect((await (await testChat(post({ chat_id: "1" }))).json()).error).toContain("Чат не найден");
  });
});
