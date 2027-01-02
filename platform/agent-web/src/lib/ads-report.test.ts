import { describe, expect, it } from "vitest";
import { funnelHeight, formatShortRange, nothingLoaded, periodBounds, periodDates, selectRows, type AdsRow } from "./ads-report";

const row = (id: string, extra: Partial<AdsRow>) => ({ id, name: id, ...extra }) as AdsRow;

describe("Экран «Реклама»", () => {
  it("считает границы периода включительно, в том числе через год", () => {
    const today = new Date(2027, 0, 5, 23, 30);
    expect(periodDates("1", today)).toEqual({ from: "2027-01-05", to: "2027-01-05" });
    expect(periodDates("7", today)).toEqual({ from: "2026-12-30", to: "2027-01-05" });
    expect(periodDates("month", today)).toEqual({ from: "2027-01-01", to: "2027-01-05" });
    expect(periodDates("prev-month", today)).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(periodDates("365", today)).toEqual({ from: "2026-01-06", to: "2027-01-05" });
    expect(periodDates("all", today)).toEqual({ from: "2024-01-05", to: "2027-01-05" });
  });

  it("форматирует короткий диапазон дат для произвольного периода", () => {
    expect(formatShortRange("2026-10-04", "2026-12-31")).toBe("04.10 – 31.12");
    expect(formatShortRange("2026-10-04", "2027-01-01")).toBe("04.10.26 – 01.01.27");
    expect(formatShortRange("", "2027-01-01")).toBe("Выбрать период");
  });

  it("сортирует и держит пустые значения внизу в обе стороны", () => {
    const rows = [row("a", { cpl: null }), row("b", { cpl: 5 }), row("c", { cpl: 9 })];
    const ids = (desc: boolean) => selectRows(rows, null, { key: "cpl", desc }).map((r) => r.id);
    expect(ids(true)).toEqual(["c", "b", "a"]);
    expect(ids(false)).toEqual(["b", "c", "a"]);
  });

  it("показывает только вложенное в выбранную кампанию или группу", () => {
    const rows = [
      row("1", { campaign_id: "x", adset_id: "s1" }),
      row("2", { campaign_id: "x", adset_id: "s2" }),
      row("3", { campaign_id: "y", adset_id: "s3" }),
    ];
    const sort = { key: "name", desc: false } as const;
    expect(selectRows(rows, { level: "campaigns", id: "x", name: "" }, sort)).toHaveLength(2);
    expect(selectRows(rows, { level: "adsets", id: "s3", name: "" }, sort)[0].id).toBe("3");
  });

  it("скрывает итоги, только если не ответил ни один кабинет", () => {
    const error = { project_id: "a", project_name: "a", error: "токен" };
    expect(nothingLoaded({ errors: [error], projects_count: 1 })).toBe(true);
    expect(nothingLoaded({ errors: [error], projects_count: 2 })).toBe(false);
    expect(nothingLoaded({ errors: [], projects_count: 0 })).toBe(false);
  });

  it("не рисует столбец для нуля и сохраняет порядок этапов", () => {
    expect(funnelHeight(0, 1000)).toBe(0);
    expect(funnelHeight(1000, 1000)).toBe(100);
    expect(funnelHeight(100, 1000)).toBeGreaterThan(funnelHeight(10, 1000));
  });
});

describe("periodBounds", () => {
  it("берёт сутки по времени пользователя, а не по Гринвичу", () => {
    const b = periodBounds("2026-12-29", "2026-12-30")!;
    expect(new Date(b.from).getTime()).toBe(new Date(2026, 11, 29).getTime());
    expect(new Date(b.to).getTime()).toBe(new Date(2026, 11, 31).getTime() - 1);
    expect(periodBounds("", "2026-12-30")).toBeNull();
  });
});
