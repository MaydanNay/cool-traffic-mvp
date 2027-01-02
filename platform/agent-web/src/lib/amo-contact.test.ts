import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { processCrmOutboxBatch } from "./crm-integrations";
import { fetchAmoDealPhone } from "./integrations/crm/amo-contact";
import { fetchBitrixDeal } from "./integrations/crm/bitrix24";
import { prisma } from "./prisma";
import { clearWorkspaceModuleCache } from "./workspace-modules";

let config: Record<string, unknown> = {};
let contacts: unknown[] = [];
let phones: string[] = [];
let clid = "";
const CLID = "ARAkLkA8rmlFeiCktEJQ-QTwRiyYHAFDLMNDBH0CD3qpjd0";
let status = 200;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  void init;
  if (url.startsWith("http://ct")) return new Response("{}");
  if (status !== 200) return new Response(null, { status });
  if (url.includes("/leads/")) return Response.json({ _embedded: { contacts } });
  return Response.json({
    custom_fields_values: [
      { field_code: "EMAIL", values: [{ value: "a@example.com" }] },
      { field_code: "PHONE", values: phones.map((value) => ({ value })) },
      { field_code: null, field_name: "CTWA clid", values: [{ value: clid }] },
    ],
  });
});

beforeEach(() => {
  config = {};
  contacts = [{ id: 1 }, { id: 2, is_main: true }];
  phones = ["8 (701) 555-44-33"];
  clid = "";
  status = 200;
  fetchMock.mockClear();
  clearWorkspaceModuleCache();
  vi.stubEnv("AMO_BASE_URL", "https://main.amocrm.ru/");
  vi.stubEnv("AMO_LONG_LIVED_TOKEN", "main-token");
  vi.stubEnv("COOL_TRAFFIC_URL", "http://ct");
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(prisma.workspaceModule, "findUnique").mockImplementation((async () => ({ enabled: true, config })) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearWorkspaceModuleCache();
});

it("читает телефон основного контакта", async () => {
  expect(await fetchAmoDealPhone("default", "55")).toEqual({ ok: true, phone: "77015554433" });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "https://main.amocrm.ru/api/v4/leads/55?with=contacts",
    "https://main.amocrm.ru/api/v4/contacts/2",
  ]);
  phones = ["12", "+7 701 000 11 22"];
  expect(await fetchAmoDealPhone("default", "55")).toEqual({ ok: true, phone: "77010001122" });
  contacts = [];
  expect(await fetchAmoDealPhone("default", "55")).toEqual({ ok: true });
  status = 204;
  expect(await fetchAmoDealPhone("default", "55")).toEqual({ ok: true });
  status = 401;
  expect(await fetchAmoDealPhone("default", "55")).toMatchObject({ ok: false });
});

it("метка клика: случайный текст из поля CRM не берётся", async () => {
  clid = CLID;
  expect(await fetchAmoDealPhone("default", "55")).toEqual({ ok: true, phone: "77015554433", ctwaClid: CLID });
  for (clid of ["нет", "-", "77015554433", `https://wa.me/${CLID}`]) {
    expect(await fetchAmoDealPhone("default", "55")).toEqual({ ok: true, phone: "77015554433" });
  }
});

it("не читает чужой аккаунт и не отдаёт токен на чужой адрес", async () => {
  vi.stubEnv("AMO_TOKEN_CLINIC", "clinic-token");
  const read = async (cfg: Record<string, unknown>) => {
    config = cfg;
    clearWorkspaceModuleCache();
    fetchMock.mockClear();
    await fetchAmoDealPhone("clinic", "55");
    return fetchMock.mock.calls[0];
  };
  expect(await read({})).toBeUndefined();
  expect(await read({ baseUrl: "https://clinic.amocrm.ru" })).toBeUndefined();
  // Ошибка в настройках и непереданная переменная видны, а не выдаются за «телефона нет»
  expect(await fetchAmoDealPhone("clinic", "55")).toMatchObject({ ok: false });
  await read({ baseUrl: "https://clinic.amocrm.ru", tokenRef: "AMO_TOKEN_NONE" });
  expect(await fetchAmoDealPhone("clinic", "55")).toMatchObject({ ok: false, error: expect.stringContaining("AMO_TOKEN_NONE") });
  expect(await read({ baseUrl: "https://evil.example", tokenRef: "AMO_TOKEN_CLINIC" })).toBeUndefined();
  expect(await read({ baseUrl: "https://clinic.amocrm.ru", tokenRef: "DATABASE_URL" })).toBeUndefined();
  const [url, init] = (await read({ baseUrl: "https://clinic.amocrm.ru", tokenRef: "AMO_TOKEN_CLINIC" }))!;
  expect(url).toContain("https://clinic.amocrm.ru/api/v4/");
  expect(init?.headers).toEqual({ Authorization: "Bearer clinic-token" });

  config = {};
  clearWorkspaceModuleCache();
  fetchMock.mockClear();
  vi.stubEnv("BITRIX24_WEBHOOK_URL", "https://portal.example/rest/1/hook");
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await fetchBitrixDeal("clinic", "7")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("сбой базы не выдаётся за отсутствие настроек", async () => {
  vi.stubEnv("AMO_TOKEN_CLINIC", "clinic-token");
  vi.stubEnv("BITRIX_CLINIC", "https://clinic.example/rest/1/hook");
  vi.stubEnv("BITRIX24_WEBHOOK_URL", "https://portal.example/rest/1/hook");
  const find = vi.mocked(prisma.workspaceModule.findUnique);
  find.mockRejectedValueOnce(new Error("db"));
  expect(await fetchAmoDealPhone("clinic", "55")).toMatchObject({ ok: false });

  config = { webhookUrlRef: "BITRIX_CLINIC" };
  find.mockRejectedValueOnce(new Error("db"));
  await fetchBitrixDeal("clinic", "7").catch(() => null);
  expect(fetchMock.mock.calls[0]?.[0]).toContain("https://clinic.example/");
});

it("продажа ждёт телефон при сбое amoCRM и уходит с ним, но не вечно", async () => {
  const event = {
    id: "ob",
    workspaceId: "default",
    target: "cool_traffic_capi",
    eventType: "purchase",
    idempotencyKey: "amocrm:default:55:won",
    attempts: 0,
    createdAt: new Date(),
    payload: { source: "crm", platform_user_id: "amocrm:55", stage: "won", value: 100 } as Record<string, unknown>,
  };
  vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
  vi.spyOn(prisma.crmOutbox, "findMany").mockImplementation((async () => [structuredClone(event)]) as never);
  vi.spyOn(prisma.crmOutbox, "update").mockImplementation((async ({ data }: never) => {
    const { payload } = data as { payload?: Record<string, unknown> };
    if (payload) event.payload = payload;
    return {};
  }) as never);
  const sent = () =>
    fetchMock.mock.calls.filter(([url]) => url.startsWith("http://ct")).map(([, init]) => JSON.parse(String(init?.body)));

  status = 500;
  expect(await processCrmOutboxBatch()).toMatchObject({ failed: 1 });
  expect(sent()).toEqual([]);
  status = 200;
  await processCrmOutboxBatch();
  expect(sent()).toMatchObject([{ event_type: "purchase", value: 100, phone: "77015554433" }]);

  // Контакт изменили: номер остаётся прежним, amoCRM больше не спрашиваем
  phones = ["77079998877"];
  fetchMock.mockClear();
  await processCrmOutboxBatch();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(sent()).toMatchObject([{ phone: "77015554433" }]);

  // Токен не работает почти неделю: продажа уходит без телефона
  delete event.payload.phone;
  event.createdAt = new Date(Date.now() - 6.5 * 86_400_000);
  status = 401;
  fetchMock.mockClear();
  await processCrmOutboxBatch();
  expect(sent()).toMatchObject([{ event_type: "purchase", value: 100 }]);
  expect(sent()[0].phone).toBeUndefined();
});

it("метка клика дочитывается один раз при известном телефоне и не переходит на другую сделку", async () => {
  type Item = { id: string; createdAt: Date; payload: Record<string, unknown> };
  const row = (id: string, payload: Record<string, unknown>): Item => ({
    id,
    createdAt: new Date(),
    payload: { source: "crm", phone: "77015554433", ...payload },
  });
  let queue: Item[] = [];
  let history: Item[] = [];
  vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
  vi.spyOn(prisma.crmOutbox, "findMany").mockImplementation((async ({ where }: never) => {
    const filter = (where as { payload?: { path: string[]; equals: string } }).payload;
    if (!filter) {
      return queue.map((item) => ({
        ...item, workspaceId: "default", target: "cool_traffic_capi", idempotencyKey: item.id, attempts: 0,
        eventType: item.payload.stage === "won" ? "purchase" : "deal.sale_cancelled",
      }));
    }
    return history.filter((item) => item.payload[filter.path[0]] === filter.equals);
  }) as never);
  vi.spyOn(prisma.crmOutbox, "update").mockImplementation((async ({ where, data }: never) => {
    const { payload } = data as { payload?: Record<string, unknown> };
    const item = history.find(({ id }) => id === (where as { id: string }).id);
    if (payload && item) item.payload = payload;
    return {};
  }) as never);
  const run = async () => {
    fetchMock.mockClear();
    await processCrmOutboxBatch();
    const sent = fetchMock.mock.calls.filter(([url]) => url.startsWith("http://ct"));
    return { amo: fetchMock.mock.calls.length - sent.length, body: JSON.parse(String(sent[0]?.[1]?.body)) };
  };

  // amoCRM не отвечает: телефон есть, поэтому продажа не ждёт
  const won = row("a", { platform_user_id: "amocrm:55", stage: "won", value: 100 });
  queue = history = [won];
  status = 500;
  expect((await run()).body).toMatchObject({ value: 100, phone: "77015554433" });
  status = 200;
  // Доступ ещё не настроен: чтением это не считается
  vi.stubEnv("AMO_LONG_LIVED_TOKEN", "");
  expect((await run()).amo).toBe(0);
  vi.stubEnv("AMO_LONG_LIVED_TOKEN", "main-token");
  // Меток нет: спросили один раз и больше не спрашиваем
  expect((await run()).amo).toBe(2);
  expect((await run()).amo).toBe(0);
  delete won.payload.amo_read;
  clid = CLID;
  expect((await run()).body).toMatchObject({ phone: "77015554433", ctwa_clid: CLID });

  // Сделку с меткой отменили, у клиента осталась другая продажа, без метки
  const cancelled = row("c", { platform_user_id: "amocrm:55", stage: "lost", value: 0, ctwa_clid: CLID });
  history = [cancelled, row("b", { platform_user_id: "bitrix24:7", stage: "won", value: 70 })];
  queue = [cancelled];
  const { body } = await run();
  expect(body).toMatchObject({ event_type: "purchase", value: 70 });
  expect(body.ctwa_clid).toBeUndefined();
});
