"use client";

import { useState } from "react";

export default function AdminLogoutButton({
  compact = false,
  label,
}: {
  compact?: boolean;
  /** Подпись рядом с иконкой. */
  label?: string;
} = {}) {
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);

  async function logout() {
    setError("");
    try {
      const res = await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(typeof data.error === "string" ? data.error : "Не удалось выйти");
      }
      window.location.assign("/login");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выйти");
      setConfirming(false);
    }
  }

  return (
    <div className="relative flex items-center">
      {confirming && !compact ? (
        <div className="flex items-center gap-1 border border-[var(--tg-border)] bg-[var(--tg-bg)] px-1.5 py-1 text-[11px] shadow-sm">
          <span className="px-1 text-[var(--tg-hint)]">Выйти?</span>
          <button
            type="button"
            onClick={() => void logout()}
            className="bg-red-600 px-2 py-0.5 font-medium text-white hover:bg-red-700"
          >
            Да
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="border border-[var(--tg-border)] bg-[var(--tg-input)] px-1.5 py-0.5 text-[var(--tg-text)] hover:opacity-80"
          >
            Нет
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming((v) => !v)}
          title={error || "Выйти"}
          aria-label={label ?? "Выйти"}
          className={
            label
              ? "mcat-btn mcat-btn--quiet"
              : "flex h-8 w-8 items-center justify-center text-[var(--tg-hint)] transition-colors hover:bg-[var(--tg-accent-soft)] hover:text-[var(--tg-text)]"
          }
        >
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
            <path
              d="M7.5 3H4.5A1.5 1.5 0 003 4.5v9A1.5 1.5 0 004.5 15h3"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M12 12.5L15 9l-3-3.5M15 9H7.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {label}
        </button>
      )}
      {confirming && compact ? (
        <div className="absolute bottom-0 left-full z-30 ml-2 flex items-center gap-1 whitespace-nowrap border border-[var(--tg-border)] bg-[var(--tg-surface)] px-2 py-1 text-[11px] shadow-md">
          <span className="px-1 text-[var(--tg-hint)]">Выйти?</span>
          <button
            type="button"
            onClick={() => void logout()}
            className="bg-red-600 px-2 py-0.5 font-medium text-white hover:bg-red-700"
          >
            Да
          </button>
          <button
            type="button"
            onClick={() => setConfirming(false)}
            className="border border-[var(--tg-border)] bg-[var(--tg-input)] px-1.5 py-0.5 text-[var(--tg-text)] hover:opacity-80"
          >
            Нет
          </button>
        </div>
      ) : null}
      {error ? (
        <span
          className={`absolute z-20 max-w-[200px] border border-red-200 bg-red-50 px-2 py-1 text-[10px] text-red-700 ${
            compact ? "bottom-0 left-full ml-2" : "bottom-full right-0 mb-1"
          }`}
        >
          {error}
        </span>
      ) : null}
    </div>
  );
}
