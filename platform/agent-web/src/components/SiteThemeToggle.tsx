"use client";

import { Moon, Sun } from "lucide-react";
import { applyClientUiTheme, getClientUiTheme } from "@/lib/ui-theme";

/**
 * Единый переключатель темы «День / Ночь» для каталога и всей платформы.
 * Видимость иконки (солнце / луна) управляется CSS по `html[data-theme]`,
 * чтобы не было мигания и расхождения гидрации на SSR.
 */
export default function SiteThemeToggle({ className = "" }: { className?: string } = {}) {
  return (
    <button
      type="button"
      className={`mads-theme ${className}`.trim()}
      title="Сменить тему"
      aria-label="Сменить тему: день или ночь"
      onClick={() => {
        const current = getClientUiTheme();
        applyClientUiTheme(current === "light" ? "dark" : "light");
      }}
    >
      <Sun size={18} aria-hidden="true" />
      <Moon size={18} aria-hidden="true" />
    </button>
  );
}
