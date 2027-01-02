"use client";

import SiteThemeToggle from "@/components/SiteThemeToggle";

/** Обёртка для обратной совместимости импортов: тема единая по cookie `maydi_theme`. */
export default function AdsThemeToggle() {
  return <SiteThemeToggle />;
}
