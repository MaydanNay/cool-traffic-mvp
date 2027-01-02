import { describe, expect, it } from "vitest";
import {
  UI_THEME_COOKIE,
  buildUiThemeCookie,
  parseUiTheme,
  readUiThemeFromCookieString,
} from "./ui-theme";

describe("ui-theme", () => {
  it("нормализует значение темы через parseUiTheme", () => {
    expect(parseUiTheme("dark")).toBe("dark");
    expect(parseUiTheme(" dark ")).toBe("dark");
    expect(parseUiTheme("light")).toBe("light");
    expect(parseUiTheme("")).toBe("light");
    expect(parseUiTheme(null)).toBe("light");
    expect(parseUiTheme(undefined)).toBe("light");
    expect(parseUiTheme("invalid")).toBe("light");
  });

  it("читает тему из строки cookie", () => {
    expect(readUiThemeFromCookieString("")).toBe("light");
    expect(readUiThemeFromCookieString("foo=bar; other=1")).toBe("light");
    expect(readUiThemeFromCookieString(`${UI_THEME_COOKIE}=dark`)).toBe("dark");
    expect(
      readUiThemeFromCookieString(`session=abc; ${UI_THEME_COOKIE}=dark; lang=ru`)
    ).toBe("dark");
    expect(
      readUiThemeFromCookieString(`session=abc; ${UI_THEME_COOKIE}=light; lang=ru`)
    ).toBe("light");
    expect(readUiThemeFromCookieString(`${UI_THEME_COOKIE}=unknown`)).toBe("light");
  });

  it("формирует cookie с правильными флагами для HTTP и HTTPS", () => {
    expect(buildUiThemeCookie("dark", false)).toBe(
      `${UI_THEME_COOKIE}=dark; Path=/; Max-Age=31536000; SameSite=Lax`
    );
    expect(buildUiThemeCookie("light", true)).toBe(
      `${UI_THEME_COOKIE}=light; Path=/; Max-Age=31536000; SameSite=Lax; Secure`
    );
  });
});
