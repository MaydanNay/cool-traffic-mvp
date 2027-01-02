"use client";

import { useState } from "react";

export type SelectOption = { value: string; label: string };

export default function StyledDropdown({
  value,
  options,
  onChange,
  disabled = false,
  className = "",
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value) || options[0];

  return (
    <div className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        className="flex w-full items-center justify-between gap-2 border border-[var(--tg-border)] bg-[var(--tg-bg)] px-3 py-1.5 text-left text-xs font-medium text-[var(--tg-text)] hover:bg-[var(--tg-input)] disabled:opacity-50"
      >
        <span className="truncate">{current?.label ?? ""}</span>
        <svg
          className={`h-3.5 w-3.5 shrink-0 text-[var(--tg-hint)] transition-transform ${open ? "rotate-180" : ""}`}
          viewBox="0 0 20 20"
          fill="currentColor"
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {open && !disabled && (
        <div className="absolute right-0 z-50 mt-1 max-h-60 min-w-full overflow-y-auto border border-[var(--tg-border)] bg-[var(--tg-bg)] shadow-lg">
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`block w-full px-3 py-2 text-left text-xs ${
                  active
                    ? "bg-[var(--tg-button)] font-medium text-[var(--tg-button-text)]"
                    : "text-[var(--tg-text)] hover:bg-[var(--tg-input)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
