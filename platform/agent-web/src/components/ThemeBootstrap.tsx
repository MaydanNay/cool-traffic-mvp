"use client";

import { useEffect } from "react";
import { readUiThemeFromCookieString } from "@/lib/ui-theme";

/**
 * Применяет сохранённую в cookie тему («День» / «Ночь») после монтирования,
 * не ломая статическую генерацию страниц Next.js.
 */
export default function ThemeBootstrap() {
  useEffect(() => {
    const theme = readUiThemeFromCookieString(document.cookie);
    document.documentElement.dataset.theme = theme;
  }, []);

  return null;
}
