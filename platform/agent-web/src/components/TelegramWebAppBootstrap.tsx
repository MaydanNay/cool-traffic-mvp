"use client";

import { useEffect } from "react";

/** Expands Telegram Mini App chrome; safe no-op outside Telegram. */
export default function TelegramWebAppBootstrap() {
  useEffect(() => {
    const tg = window.Telegram?.WebApp;
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
    } catch {
      /* ignore */
    }
  }, []);

  return null;
}
