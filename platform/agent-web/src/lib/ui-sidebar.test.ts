import { describe, expect, it } from "vitest";
import {
  UI_SIDEBAR_COOKIE,
  buildSidebarCookie,
  parseSidebarCollapsed,
  readSidebarCollapsedFromCookieString,
} from "./ui-sidebar";

describe("ui-sidebar", () => {
  it("разбирает значение через parseSidebarCollapsed", () => {
    expect(parseSidebarCollapsed("collapsed")).toBe(true);
    expect(parseSidebarCollapsed(" collapsed ")).toBe(true);
    expect(parseSidebarCollapsed("expanded")).toBe(false);
    expect(parseSidebarCollapsed("")).toBe(false);
    expect(parseSidebarCollapsed(null)).toBe(false);
    expect(parseSidebarCollapsed(undefined)).toBe(false);
    expect(parseSidebarCollapsed("invalid")).toBe(false);
  });

  it("читает состояние из строки cookie", () => {
    expect(readSidebarCollapsedFromCookieString("")).toBe(false);
    expect(readSidebarCollapsedFromCookieString("foo=bar; other=1")).toBe(false);
    expect(readSidebarCollapsedFromCookieString(`${UI_SIDEBAR_COOKIE}=collapsed`)).toBe(
      true
    );
    expect(
      readSidebarCollapsedFromCookieString(
        `session=abc; ${UI_SIDEBAR_COOKIE}=collapsed; lang=ru`
      )
    ).toBe(true);
    expect(
      readSidebarCollapsedFromCookieString(
        `session=abc; ${UI_SIDEBAR_COOKIE}=expanded; lang=ru`
      )
    ).toBe(false);
    expect(readSidebarCollapsedFromCookieString(`${UI_SIDEBAR_COOKIE}=unknown`)).toBe(
      false
    );
  });

  it("формирует cookie с правильными флагами для HTTP и HTTPS", () => {
    expect(buildSidebarCookie(true, false)).toBe(
      `${UI_SIDEBAR_COOKIE}=collapsed; Path=/; Max-Age=31536000; SameSite=Lax`
    );
    expect(buildSidebarCookie(false, true)).toBe(
      `${UI_SIDEBAR_COOKIE}=expanded; Path=/; Max-Age=31536000; SameSite=Lax; Secure`
    );
  });
});
