import { describe, expect, it } from "vitest";
import { formatAmount, formatPercent, formatStamp, jobLabel } from "./ads-format";

describe("Форматы пульта рекламы", () => {
  it("переводит UTC сервиса в местное время", () => {
    const before = process.env.TZ;
    process.env.TZ = "Asia/Almaty";
    try {
      expect(formatStamp("2026-12-28T03:15:00+00:00")).toBe("28 дек, 08:15");
      expect(formatStamp("2026-12-31T20:00:00Z")).toBe("1 янв, 01:00");
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it("показывает даты и время без пояса как есть", () => {
    expect(formatStamp("2026-05-03 23:59:10")).toBe("3 мая, 23:59");
    expect(formatStamp("2026-12-21")).toBe("21 дек");
  });

  it("не ломается на пустых и незнакомых значениях", () => {
    expect(formatStamp(null)).toBe("—");
    expect(formatStamp("вчера")).toBe("вчера");
    expect(formatStamp("2026-13-01")).toBe("2026-13-01");
    expect(formatPercent(null)).toBe("—");
    expect(formatAmount(undefined, "KZT")).toBe("—");
    expect(jobLabel("new-job")).toBe("new-job");
  });

  it("разделяет разряды и ставит знак валюты", () => {
    expect(formatAmount(184500, "KZT").replace(/\s/g, " ")).toBe("184 500 ₸");
    expect(formatAmount(12.5, "AED").replace(/\s/g, " ")).toBe("12,5 AED");
    expect(formatAmount(0)).toBe("0");
    expect(formatPercent(-63)).toBe("-63%");
  });
});
