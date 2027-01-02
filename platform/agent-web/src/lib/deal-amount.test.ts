import { describe, expect, it } from "vitest";
import { isValidDealAmount, parseDealAmount } from "./deal-amount";

describe("parseDealAmount", () => {
  it.each([
    ["150000", 150000],
    ["150 000", 150000],
    ["150\u00a0000 ₸", 150000],
    ["150.000", 150000],
    ["1,250,000", 1250000],
    ["1500,50", 1500.5],
  ])("%s → %d", (raw, amount) => expect(parseDealAmount(raw)).toBe(amount));

  it.each(["", "0", "-5", "сто", "1e5", "15 тыс", "99999999999"])("не принимает «%s»", (raw) =>
    expect(parseDealAmount(raw)).toBeNull()
  );

  it("API пускает ноль, но не минус и не строку", () => {
    expect([0, 5, -1, Number.NaN, "5"].map(isValidDealAmount)).toEqual([true, true, false, false, false]);
  });
});
