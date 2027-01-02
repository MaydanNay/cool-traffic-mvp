import { afterEach, describe, expect, it, vi } from "vitest";
import { adminRequest, NO_CONNECTION } from "@/lib/admin-request";

afterEach(() => vi.unstubAllGlobals());

describe("adminRequest", () => {
  it("шлёт JSON и возвращает ответ", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"ok":true}'));
    vi.stubGlobal("fetch", fetchMock);
    await expect(adminRequest("/api/x", { method: "PUT", json: { a: 1 } })).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "PUT", body: '{"a":1}' });
  });

  it("обрыв сети объясняет по-русски", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(adminRequest("/api/x")).rejects.toThrow(NO_CONNECTION);
  });

  it("берёт текст ошибки из ответа, а без него показывает код", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":"Нельзя"}', { status: 400 })));
    await expect(adminRequest("/api/x")).rejects.toThrow("Нельзя");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>", { status: 502 })));
    await expect(adminRequest("/api/x")).rejects.toThrow("Ошибка сервера (502)");
  });
});

describe("adminRequest с login", () => {
  it("на вход уводит только без входа: отказ по роли зациклил бы страницу", async () => {
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":"Нельзя"}', { status: 403 })));
    await expect(adminRequest("/api/x", { login: true })).rejects.toThrow("Нельзя");
    expect(assign).not.toHaveBeenCalled();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":"Вход"}', { status: 401 })));
    await expect(adminRequest("/api/x", { login: true })).rejects.toThrow("Вход");
    expect(assign).toHaveBeenCalledWith("/login");
  });
});
