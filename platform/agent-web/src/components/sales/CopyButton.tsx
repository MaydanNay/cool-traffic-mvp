"use client";

import { Check, Copy } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import { useCopy } from "@/components/agent/AgentDialog";

/** Копирует текст. Если браузер не дал, говорит об этом рядом с кнопкой. */
export default function CopyButton({
  text,
  label = "Копировать",
  title,
  primary = false,
}: {
  text: string;
  label?: string;
  /** Полное название действия, когда таких кнопок на экране много */
  title?: string;
  primary?: boolean;
}) {
  const { copied, failed, copy } = useCopy();
  return (
    <>
      <button
        type="button"
        className={`mcat-btn ${primary ? "mcat-btn--primary" : "mcat-btn--quiet"}`}
        aria-label={title && !copied ? title : undefined}
        disabled={!text}
        onClick={() => void copy(text)}
      >
        {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        <span aria-live="polite">{copied ? "Скопировано" : label}</span>
      </button>
      {failed && <AdsNote tone="error">Браузер не дал скопировать. Выделите текст вручную.</AdsNote>}
    </>
  );
}
