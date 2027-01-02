import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as POST_AMO } from "@/app/api/webhooks/amocrm/route";
import { POST as POST_BITRIX } from "@/app/api/webhooks/bitrix/route";
import { processCrmOutboxBatch } from "./crm-integrations";
import { prisma } from "./prisma";
import { clearWorkspaceModuleCache } from "./workspace-modules";

const seen = (globalThis as unknown as { externalDealSeen: Map<string, number> }).externalDealSeen;

type Row = { eventType: string; idempotencyKey: string; payload: Record<string, unknown> };

/** Очередь в памяти: вебхуки пишут в неё и по ней же узнают прошлое состояние сделки. */
let rows: Row[] = [];
let config: Record<string, unknown> = {};

beforeEach(() => {
  rows = [];
  config = {};
  seen.clear();
  clearWorkspaceModuleCache();
  vi.stubEnv("AMOCRM_WEBHOOK_SECRET", "s");
  vi.stubEnv("BITRIX24_WEBHOOK_SECRET", "s");
  vi.stubEnv("BITRIX24_WEBHOOK_URL", "https://portal.example/rest/1/hook");
  vi.spyOn(prisma.workspaceModule, "findUnique").mockImplementation((async () => ({ enabled: true, config })) as never);
  vi.spyOn(prisma.bitrixSyncState, "upsert").mockResolvedValue({} as never);
  vi.spyOn(prisma.crmOutbox, "findMany").mockResolvedValue([] as never);
  vi.spyOn(prisma.crmOutbox, "findUnique").mockImplementation((async ({ where }: never) =>
    rows.find((r) => r.idempotencyKey === (where as Row).idempotencyKey) ?? null) as never);
  vi.spyOn(prisma.crmOutbox, "findFirst").mockImplementation((async ({ where }: never) => {
    const w = where as { idempotencyKey: { startsWith: string }; eventType: { in: string[] } };
    return (
      rows.findLast(
        (r) => r.idempotencyKey.startsWith(w.idempotencyKey.startsWith) && w.eventType.in.includes(r.eventType)
      ) ?? null
    );
  }) as never);
  vi.spyOn(prisma.crmOutbox, "create").mockImplementation((async ({ data }: never) => {
    rows.push(JSON.parse(JSON.stringify(data)));
    return { id: String(rows.length) };
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearWorkspaceModuleCache();
});

const log = () => rows.map((r) => [r.eventType, r.payload.stage, r.payload.value]);

async function amo(kind: "status" | "update" | "add", fields: Record<string, string | number>, index = 0) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries({ id: 55, pipeline_id: 1, ...fields })) {
    body.set(`leads[${kind}][${index}][${k}]`, String(v));
  }
  const res = await POST_AMO(new Request("http://localhost/api/webhooks/amocrm?secret=s", { method: "POST", body }));
  expect(res.status).toBe(200);
}

describe("Продажи из amoCRM", () => {
  it("исправляет сумму, отменяет продажу и снова её закрывает", async () => {
    await amo("status", { status_id: 142, price: 150000 });
    await amo("update", { status_id: 142, price: 150000 }); // ничего не изменилось
    await amo("update", { status_id: 142, price: 120000 });
    await amo("status", { status_id: 777, price: 120000 }); // вернули в работу
    await amo("status", { status_id: 778, price: 120000 });
    await amo("status", { status_id: 142, price: 90000 });
    await amo("status", { status_id: 143, price: 90000 });
    expect(log()).toEqual([
      ["purchase", "won", 150000],
      ["purchase", "won", 120000],
      ["deal.sale_cancelled", "in_progress", 0],
      ["purchase", "won", 90000],
      ["deal.sale_cancelled", "lost", 0],
    ]);
    expect(new Set(rows.map((r) => r.idempotencyKey)).size).toBe(5);
    expect(rows[3].payload.event_id).toBe("amocrm:default:55:won");
  });

  it("не отменяет продажу при переходе в другую воронку и не создаёт её из правки или импорта", async () => {
    await amo("update", { status_id: 142, price: 5000 });
    await amo("add", { status_id: 142, price: 5000 });
    expect(rows).toEqual([]);
    await amo("status", { status_id: 142, price: 5000 });
    await amo("status", { status_id: 900, pipeline_id: 2, price: 5000 });
    expect(log()).toEqual([["purchase", "won", 5000]]);
  });

  it("пропускает устаревший вебхук и собственный этап отмены берёт из настроек", async () => {
    config = { wonStatusIds: ["200"], cancelStatusIds: ["201"] };
    await amo("status", { status_id: 200, price: 7000, last_modified: 100 });
    await amo("status", { status_id: 143, last_modified: 90 });
    await amo("status", { status_id: 300, last_modified: 110 }); // следующий этап после оплаты
    expect(rows).toHaveLength(1);
    await amo("status", { status_id: 201, last_modified: 120 });
    expect(log()[1]).toEqual(["deal.sale_cancelled", "in_progress", 0]);
  });

  it("одновременные вебхуки одной сделки идут по очереди", async () => {
    await Promise.all([
      amo("status", { status_id: 142, price: 1000 }),
      amo("status", { status_id: 142, price: 2000 }),
      amo("status", { status_id: 143 }),
    ]);
    expect(log()).toEqual([
      ["purchase", "won", 1000],
      ["purchase", "won", 2000],
      ["deal.sale_cancelled", "lost", 0],
    ]);
  });

  it("правка полей не мешает опоздавшему «успешно»", async () => {
    await amo("update", { status_id: 142, price: 5000, last_modified: 20 });
    await amo("status", { status_id: 142, price: 5000, last_modified: 10 });
    expect(log()).toEqual([["purchase", "won", 5000]]);
  });

  it("опоздавшее «успешно» не создаёт продажу, если правка уже показала другой этап", async () => {
    await amo("update", { status_id: 777, last_modified: 20 });
    await amo("status", { status_id: 142, price: 5000, last_modified: 10 });
    expect(rows).toEqual([]);
  });

  it("отменяет продажи, записанные без статуса, кроме перехода в другую воронку", async () => {
    const legacy = () => ({
      eventType: "purchase",
      idempotencyKey: "amocrm:default:55:won",
      payload: { stage: "won", value: 100, platform_user_id: "amocrm:55" },
    });
    rows = [legacy()];
    await amo("status", { status_id: 900, pipeline_id: 2, old_status_id: 142, old_pipeline_id: 1 });
    expect(rows).toHaveLength(1);
    await amo("status", { status_id: 777, old_status_id: 142 });
    expect(log()[1]).toEqual(["deal.sale_cancelled", "in_progress", 0]);

    rows = [legacy()];
    await amo("status", { status_id: 777 }); // прежний статус не прислали
    expect(rows).toHaveLength(2);

    rows = [legacy()];
    config = { wonStatusIds: ["200"] };
    clearWorkspaceModuleCache();
    await amo("status", { status_id: 300, old_status_id: 200 });
    expect(rows).toHaveLength(1);
  });

  it("вебхуки в обратном порядке: побеждает более новый", async () => {
    await amo("status", { status_id: 777, last_modified: 20 });
    await amo("status", { status_id: 142, price: 5000, last_modified: 10 });
    expect(rows).toEqual([]);
  });

  it("повторно доставленное старое «успешно» не создаёт продажу после отказа", async () => {
    await amo("status", { status_id: 143, last_modified: 50 });
    seen.clear(); // сервер перезапустили: помнит только база
    await amo("status", { status_id: 142, price: 5000, last_modified: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "skipped", payload: { stage: "lost" } });
    await amo("status", { status_id: 143, last_modified: 80 });
    await amo("status", { status_id: 142, price: 5000, last_modified: 60 });
    expect(rows).toHaveLength(2);
    await amo("status", { status_id: 142, price: 6000, last_modified: 90 });
    expect(log()[2]).toEqual(["purchase", "won", 6000]);
  });
});

describe("Продажи из Битрикс24", () => {
  it("читает сделку с портала по номеру из стандартного события", async () => {
    let deal: Record<string, unknown> = {};
    let broken = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (broken) {
          broken = false;
          throw new Error("ECONNRESET"); // первый запрос обрывается, его нужно повторить
        }
        return Response.json({ result: url.includes("crm.contact.get") ? { PHONE: [{ VALUE: "+77010001122" }] } : deal });
      })
    );
    const send = async (next: Record<string, unknown>) => {
      deal = { CONTACT_ID: "3", CURRENCY_ID: "KZT", ...next };
      const body = new URLSearchParams({
        event: "ONCRMDEALUPDATE",
        "data[FIELDS][ID]": "7",
        "auth[application_token]": "s",
      });
      const res = await POST_BITRIX(new Request("http://localhost/api/webhooks/bitrix", { method: "POST", body }));
      expect(res.status).toBe(200);
    };
    const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
    await send({ STAGE_ID: "C2:WON", OPPORTUNITY: "1.00", MOVED_TIME: old }); // правка давно закрытой сделки
    expect(rows).toEqual([]);
    await send({ STAGE_ID: "C2:WON", OPPORTUNITY: "150000.00", MOVED_TIME: new Date().toISOString() });
    await send({ STAGE_ID: "C2:WON", OPPORTUNITY: "120000.00", MOVED_TIME: old });
    await send({ STAGE_ID: "C2:LOSE", OPPORTUNITY: "120000.00" });
    await send({ STAGE_ID: "C2:WON", OPPORTUNITY: "500", CURRENCY_ID: "USD" });
    expect(log()).toEqual([
      ["purchase", "won", 150000],
      ["purchase", "won", 120000],
      ["deal.sale_cancelled", "lost", 0],
      ["purchase", "won", 0],
    ]);
    expect(rows[0].payload).toMatchObject({ phone: "+77010001122", platform_user_id: "bitrix24:7" });
  });
});

it("отправка идёт по последнему состоянию сделки, вторая продажа клиента сохраняется", async () => {
  vi.stubEnv("COOL_TRAFFIC_URL", "http://ct");
  const item = (id: number, stage: string, value = 0) => ({
    payload: {
      source: "crm",
      platform_user_id: `amocrm:${id}`,
      phone: "7701",
      stage,
      value,
      event_id: `amocrm:default:${id}:won`,
    },
  });
  const cancel = {
    id: "ob",
    workspaceId: "default",
    target: "cool_traffic_capi",
    eventType: "deal.sale_cancelled",
    idempotencyKey: "k",
    attempts: 0,
    createdAt: new Date(),
    ...item(55, "lost"),
  };
  vi.spyOn(prisma.crmOutbox, "updateMany").mockResolvedValue({ count: 1 } as never);
  vi.spyOn(prisma.crmOutbox, "update").mockResolvedValue({} as never);
  const fetchMock = vi.fn(async (...args: [string, RequestInit]) => (void args, new Response("{}")));
  vi.stubGlobal("fetch", fetchMock);
  let history: unknown[] = [];
  vi.spyOn(prisma.crmOutbox, "findMany").mockImplementation((async ({ where }: never) => {
    const w = where as { status?: unknown; payload: { path: [string]; equals: string } };
    if (w.status) return [cancel];
    return (history as { payload: Record<string, unknown> }[]).filter(
      (r) => r.payload[w.payload.path[0]] === w.payload.equals
    );
  }) as never);

  history = [item(55, "lost"), item(55, "won", 100)];
  await processCrmOutboxBatch();
  history = [item(55, "lost"), item(56, "won", 500), item(55, "won", 100)];
  await processCrmOutboxBatch();
  // Телефон появился после этого события: вторую продажу ищем уже по нему
  history = [item(55, "lost"), item(56, "won", 500)].map((r) => ({ payload: { ...r.payload, phone: "77015554433" } }));
  await processCrmOutboxBatch();
  expect(JSON.parse(String(fetchMock.mock.calls.pop()![1].body))).toMatchObject({
    phone: "77015554433",
    event_type: "purchase",
    value: 500,
  });
  history = [item(55, "won", 90), item(55, "lost")]; // закрыли снова, пока отмена ждала
  expect(await processCrmOutboxBatch()).toMatchObject({ skipped: 1 });

  expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)))).toMatchObject([
    { event_type: "sale_cancelled", stage: "lost", platform_user_id: "amocrm:55" },
    { event_type: "purchase", value: 500, event_id: "amocrm:default:56:won" },
  ]);
});
