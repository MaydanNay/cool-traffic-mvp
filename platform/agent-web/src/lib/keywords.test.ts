import { describe, expect, it } from "vitest";
import { isValidHttpUrl, normalizeKeywordPhrase, parseKeywordInput } from "./keywords";

describe("parseKeywordInput", () => {
  it("allows empty message and link (silent keyword)", () => {
    const parsed = parseKeywordInput({
      enabled: true,
      keyword: "прайс",
      matchMode: "contains",
      message: "",
      link: "",
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.message).toBeNull();
      expect(parsed.data.link).toBeNull();
      expect(parsed.data.keyword).toBe("прайс");
    }
  });

  it("rejects invalid link", () => {
    const parsed = parseKeywordInput({
      enabled: true,
      keyword: "x",
      message: "",
      link: "not-a-url",
    });
    expect(parsed.ok).toBe(false);
  });
});

describe("normalizeKeywordPhrase", () => {
  it("collapses whitespace", () => {
    expect(normalizeKeywordPhrase("  ai   creator  ")).toBe("ai creator");
  });
});

describe("isValidHttpUrl", () => {
  it("accepts https", () => {
    expect(isValidHttpUrl("https://example.com/a")).toBe(true);
    expect(isValidHttpUrl("ftp://x")).toBe(false);
  });
});
