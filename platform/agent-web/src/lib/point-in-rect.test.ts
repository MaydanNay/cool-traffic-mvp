import { describe, expect, it } from "vitest";
import { isPointInRect } from "./point-in-rect";

const dialog = { left: 400, right: 960, top: 12, bottom: 468 };

describe("Клик по окну заявки", () => {
  it("полоса прокрутки у правого края относится к окну", () => {
    expect(isPointInRect({ clientX: 952, clientY: 72 }, dialog)).toBe(true);
  });

  it("фон вокруг окна к нему не относится", () => {
    expect(isPointInRect({ clientX: 20, clientY: 300 }, dialog)).toBe(false);
    expect(isPointInRect({ clientX: 1000, clientY: 300 }, dialog)).toBe(false);
    expect(isPointInRect({ clientX: 600, clientY: 5 }, dialog)).toBe(false);
    expect(isPointInRect({ clientX: 600, clientY: 475 }, dialog)).toBe(false);
  });
});
