import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POST as POST_CATALOG_LEAD,
  resetCatalogLeadRateLimit,
} from "@/app/api/public/catalog-lead/route";
import * as crmService from "./crm-service";

function makeRequest(body: unknown, ip = "203.0.113.10") {
  return new Request("http://localhost/api/public/catalog-lead", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify(body),
  });
}

describe("Публичный API заявок с каталога maydi (/api/public/catalog-lead)", () => {
  beforeEach(() => {
    resetCatalogLeadRateLimit();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("валидирует имя и контакт (400)", async () => {
    const resNoName = await POST_CATALOG_LEAD(
      makeRequest({ name: "А", contact: "+77011234567" })
    );
    expect(resNoName.status).toBe(400);

    const resNoContact = await POST_CATALOG_LEAD(
      makeRequest({ name: "Айгерим", contact: "12" })
    );
    expect(resNoContact.status).toBe(400);
  });

  it("honeypot блокирует спам без записи в CRM", async () => {
    const ingestSpy = vi.spyOn(crmService, "ingestCrmLeadEvent");
    const res = await POST_CATALOG_LEAD(
      makeRequest({
        name: "Spam Bot",
        contact: "+77010000000",
        website: "http://spam.example",
      })
    );
    expect(res.status).toBe(200);
    expect(ingestSpy).not.toHaveBeenCalled();
  });

  it("создаёт сделку в CRM с выбранными модулями и возвращает 201", async () => {
    const ingestSpy = vi
      .spyOn(crmService, "ingestCrmLeadEvent")
      .mockResolvedValue({
        duplicate: false,
        leadId: "lead-cat-1",
        dealId: "deal-cat-1",
      });

    const res = await POST_CATALOG_LEAD(
      makeRequest({
        name: "Данияр",
        contact: "@daniyar_kz",
        company: "Клиника Астана",
        packageName: "Отдел продаж под ключ",
        selectedIds: ["crm-attribution", "ai-seller", "unknown-id"],
        comment: "Нужен запуск на следующей неделе",
      })
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as { ok: boolean; dealId: string; leadId: string };
    expect(json).toEqual({ ok: true, dealId: "deal-cat-1", leadId: "lead-cat-1" });

    expect(ingestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "web",
        name: "Данияр",
        username: "daniyar_kz",
        phone: undefined,
        title: expect.stringContaining("Отдел продаж под ключ"),
        notes: expect.stringContaining("CRM и воронка сделок"),
      })
    );
  });

  it("rate-limit: 6-я заявка подряд с одного IP возвращает 429", async () => {
    vi.spyOn(crmService, "ingestCrmLeadEvent").mockResolvedValue({
      duplicate: false,
      leadId: "l1",
      dealId: "d1",
    });

    for (let i = 1; i <= 5; i++) {
      const r = await POST_CATALOG_LEAD(
        makeRequest({ name: `Клиент ${i}`, contact: `+7701000000${i}` }, "198.51.100.7")
      );
      expect(r.status).toBe(201);
    }

    const r6 = await POST_CATALOG_LEAD(
      makeRequest({ name: "Клиент 6", contact: "+77010000006" }, "198.51.100.7")
    );
    expect(r6.status).toBe(429);
  });

  it("дедуплицирует selectedIds и распознаёт email и ссылку t.me/username", async () => {
    const ingestSpy = vi
      .spyOn(crmService, "ingestCrmLeadEvent")
      .mockResolvedValue({
        duplicate: false,
        leadId: "l-email",
        dealId: "d-email",
      });

    const resEmail = await POST_CATALOG_LEAD(
      makeRequest(
        {
          name: "Мадина",
          contact: "madina@company.kz",
          selectedIds: ["crm-attribution", "crm-attribution", "ai-seller"],
        },
        "203.0.113.55"
      )
    );
    expect(resEmail.status).toBe(201);
    const emailCall = ingestSpy.mock.calls[0][0];
    expect(emailCall.email).toBe("madina@company.kz");
    expect(emailCall.phone).toBeUndefined();
    expect(emailCall.notes).toContain("Выбранные решения (2)");

    const resTme = await POST_CATALOG_LEAD(
      makeRequest(
        {
          name: "Ерлан",
          contact: "https://t.me/erlan_kz",
        },
        "203.0.113.56"
      )
    );
    expect(resTme.status).toBe(201);
    const tmeCall = ingestSpy.mock.calls[1][0];
    expect(tmeCall.username).toBe("erlan_kz");
    expect(tmeCall.phone).toBeUndefined();
  });

  it("принимает заявку по новой карточке autoposting без записи в рабочую CRM и Telegram", async () => {
    vi.stubEnv("ADMIN_BOT_TOKEN", "");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const ingestSpy = vi
      .spyOn(crmService, "ingestCrmLeadEvent")
      .mockResolvedValue({
        duplicate: false,
        leadId: "lead-auto-1",
        dealId: "deal-auto-1",
      });

    const res = await POST_CATALOG_LEAD(
      makeRequest(
        {
          name: "Алина",
          contact: "@alina_smm",
          company: "Студия контента",
          selectedIds: ["autoposting"],
          comment: "Нужен автопостинг в Telegram",
        },
        "203.0.113.77"
      )
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as { ok: boolean; dealId: string; leadId: string };
    expect(json).toEqual({ ok: true, dealId: "deal-auto-1", leadId: "lead-auto-1" });

    expect(ingestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Заявка с каталога: Алина — Автопостинг в соцсети",
        username: "alina_smm",
        notes: expect.stringContaining("Выбранные решения (1): Автопостинг в соцсети"),
      })
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("поддерживает заявки с лендинга обучения (/training) и нормализует неизвестный sourcePage", async () => {
    vi.stubEnv("ADMIN_BOT_TOKEN", "");
    const ingestSpy = vi
      .spyOn(crmService, "ingestCrmLeadEvent")
      .mockResolvedValue({
        duplicate: false,
        leadId: "lead-train-1",
        dealId: "deal-train-1",
      });

    const resTrain = await POST_CATALOG_LEAD(
      makeRequest(
        {
          name: "Нурлан",
          contact: "+77015556677",
          company: "ТОО Пример, Алматы",
          packageName: "Офлайн-воркшоп Claude Code (2–3 часа · 300 000 ₸)",
          sourcePage: "training",
          comment: "Команда 10 человек",
        },
        "203.0.113.88"
      )
    );
    expect(resTrain.status).toBe(201);
    expect(resTrain.headers.get("cache-control")).toBe("no-store");
    expect(resTrain.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ingestSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Заявка на обучение: Нурлан — Офлайн-воркшоп Claude Code (2–3 часа · 300 000 ₸)",
        notes: expect.stringContaining("Источник: лендинг обучения maydi (/training)"),
      })
    );

    const resBad = await POST_CATALOG_LEAD(
      makeRequest(
        {
          name: "Тест",
          contact: "+77010001122",
          sourcePage: "../evil",
        },
        "203.0.113.89"
      )
    );
    expect(resBad.status).toBe(201);
    const secondCall = ingestSpy.mock.calls[1][0];
    expect(secondCall.title).toContain("Заявка с каталога: Тест");
    expect(secondCall.notes).toContain("Источник: публичный каталог maydi (/catalog)");
  });
});
