import { describe, expect, it } from "vitest";
import { formatDuration, formatStamp, yesterday } from "./ads-format";
import { describeRun, runErrors } from "./ads-run";
import { parseCron, toCron } from "./ads-settings";

describe("Итоги запусков", () => {
  it("объясняет алерты словами и отличает повтор", () => {
    const [block] = describeRun("alerts", {
      projects: { a: { detected: ["high_cpl", "no_leads"], sent: ["no_leads"], delivery: "sent" } },
    });
    expect(block.lines).toEqual(["Высокая цена лида, уже сообщали", "Нет лидов", "Отправлено в Telegram"]);
    expect(
      describeRun("alerts", { projects: { a: { detected: [], delivery: "nothing_to_send" } } })[0].lines
    ).toEqual(["Проблем не найдено"]);
  });

  it("понимает РНП с данными и из истории, CAPI и пустой результат", () => {
    expect(
      describeRun("rnp", {
        projects: { a: { rows: [{ date: "2026-12-01", action: "updated" }, { date: "2026-12-02", action: "inserted", row: 14 }] } },
      })[0].rows
    ).toEqual([
      { date: "2026-12-01", action: "updated", row: null, data: null },
      { date: "2026-12-02", action: "inserted", row: 14, data: null },
    ]);
    const [capi] = describeRun("capi_sync", {
      projects: { a: { sent: ["1", "2"], failed: [{ error: "x" }] } },
    });
    expect(capi.lines).toEqual(["Отправлено событий: 2"]);
    expect(capi.warnings).toEqual(["Meta не приняла: 1"]);
    expect(describeRun("rnp", {})).toEqual([]);
    expect(runErrors({ errors: { "a:ev1": "сбой" } })).toEqual([{ id: "a", text: "сбой" }]);
  });
});

describe("Расписание", () => {
  it("переводит простое расписание в форму и обратно", () => {
    expect(parseCron("5 8 * * *", false)).toEqual({ time: "08:05", day: "*" });
    expect(parseCron("0 9 * * mon", true)).toEqual({ time: "09:00", day: "mon" });
    expect(toCron("08:05")).toBe("5 8 * * *");
    expect(toCron("09:00", "fri")).toBe("0 9 * * fri");
  });

  it("не трогает сложное расписание", () => {
    for (const cron of ["*/30 8 * * *", "0 8 1 * *", "0 8 * * mon-fri", "0 25 * * *", ""]) {
      expect(parseCron(cron, false)).toBeNull();
    }
    expect(parseCron("0 9 * * *", true)).toBeNull();
  });

  it("считает вчера в поясе сервиса", () => {
    const now = new Date("2026-12-31T20:00:00Z");
    expect(yesterday("Asia/Almaty", now)).toBe("2026-12-31");
    expect(yesterday("UTC", now)).toBe("2026-12-30");
    expect(yesterday("нет/такого", now)).toMatch(/^2026-12-3[01]$/);
  });

  it("показывает время в поясе сервиса", () => {
    expect(formatStamp("2026-12-31T20:00:00Z", "Asia/Almaty")).toBe("1 янв, 01:00");
    expect(formatDuration("2026-12-31T20:00:00Z", "2026-12-31T20:02:05Z")).toBe("2 мин 5 с");
    expect(formatDuration("2026-12-31T20:00:00Z", null)).toBe("");
  });
});
