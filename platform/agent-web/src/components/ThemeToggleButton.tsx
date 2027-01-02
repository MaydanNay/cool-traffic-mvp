"use client";

import { useEffect, useState } from "react";
import {
  applyClientUiTheme,
  getClientUiTheme,
  UI_THEME_EVENT,
  type UiTheme,
} from "@/lib/ui-theme";

/**
 * Компактный сегментный переключатель светлой («День») и тёмной («Ночь») темы.
 * Синхронизируется через cookie `maydi_theme` и событие `maydi-theme-change`.
 */
export default function ThemeToggleButton({
  className = "",
  initialTheme = "light",
}: {
  className?: string;
  initialTheme?: UiTheme;
} = {}) {
  const [theme, setTheme] = useState<UiTheme>(initialTheme);

  useEffect(() => {
    setTheme(getClientUiTheme());

    function onThemeChange(event: Event) {
      const custom = event as CustomEvent<UiTheme>;
      if (custom.detail === "light" || custom.detail === "dark") {
        setTheme(custom.detail);
      } else {
        setTheme(getClientUiTheme());
      }
    }

    window.addEventListener(UI_THEME_EVENT, onThemeChange);
    return () => {
      window.removeEventListener(UI_THEME_EVENT, onThemeChange);
    };
  }, []);

  function selectTheme(next: UiTheme) {
    setTheme(next);
    applyClientUiTheme(next);
  }

  const isLight = theme === "light";
  const isDark = theme === "dark";

  return (
    <div
      role="group"
      aria-label="Тема оформления"
      className={`inline-flex h-8 shrink-0 items-center border border-[var(--tg-border)] bg-[var(--tg-input)] p-0.5 ${className}`}
    >
      <button
        type="button"
        aria-pressed={isLight}
        onClick={() => selectTheme("light")}
        className={`inline-flex h-full items-center gap-1.5 px-2.5 text-[11px] font-medium transition-colors ${
          isLight
            ? "bg-[var(--tg-button)] text-[var(--tg-button-text)]"
            : "text-[var(--tg-hint)] hover:text-[var(--tg-text)]"
        }`}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2" />
          <path d="M12 20v2" />
          <path d="m4.93 4.93 1.41 1.41" />
          <path d="m17.66 17.66 1.41 1.41" />
          <path d="M2 12h2" />
          <path d="M20 12h2" />
          <path d="m6.34 17.66-1.41 1.41" />
          <path d="m19.07 4.93-1.41 1.41" />
        </svg>
        <span>День</span>
      </button>
      <button
        type="button"
        aria-pressed={isDark}
        onClick={() => selectTheme("dark")}
        className={`inline-flex h-full items-center gap-1.5 px-2.5 text-[11px] font-medium transition-colors ${
          isDark
            ? "bg-[var(--tg-button)] text-[var(--tg-button-text)]"
            : "text-[var(--tg-hint)] hover:text-[var(--tg-text)]"
        }`}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
        <span>Ночь</span>
      </button>
    </div>
  );
}
