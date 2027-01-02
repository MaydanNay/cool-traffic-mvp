"use client";

import { useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, X } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import { useDialog } from "@/lib/use-dialog";

/** Окно поверх раздела. onClose = null, пока закрывать нельзя. */
export default function AgentDialog({
  title,
  sub,
  wide = false,
  onClose,
  foot,
  children,
}: {
  title: string;
  sub?: ReactNode;
  wide?: boolean;
  onClose: (() => void) | null;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const ref = useDialog<HTMLDivElement>(true, onClose);
  const titleId = useId();
  return createPortal(
    <div
      className="mteam-scrim maudit mteam"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`magent-dialog ${wide ? "magent-dialog--wide" : ""}`}
      >
        <div className="magent-dialog__head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {sub && <p className="mteam-sub">{sub}</p>}
          </div>
          <button
            type="button"
            className="magent-icon"
            aria-label="Закрыть"
            disabled={!onClose}
            onClick={() => onClose?.()}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="magent-dialog__body">{children}</div>
        {foot && <div className="magent-dialog__foot">{foot}</div>}
      </div>
    </div>,
    document.querySelector(".mcat") ?? document.body
  );
}

/** Подтверждение действия, которое не отменить. */
export function ConfirmDialog({
  title,
  text,
  action = "Удалить",
  onCancel,
  onConfirm,
}: {
  title: string;
  text: string;
  action?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <AgentDialog
      title={title}
      onClose={onCancel}
      foot={
        <>
          <button type="button" data-autofocus className="mcat-btn mcat-btn--quiet" onClick={onCancel}>
            Отмена
          </button>
          <button type="button" className="mcat-btn mcat-btn--quiet mteam-danger" onClick={onConfirm}>
            {action}
          </button>
        </>
      }
    >
      <p className="maudit-text">{text}</p>
    </AgentDialog>
  );
}

/** Просмотр длинного текста с копированием. */
export function TextDialog({
  title,
  sub,
  text,
  onClose,
}: {
  title: string;
  sub?: ReactNode;
  /** null, пока текст загружается */
  text: string | null;
  onClose: () => void;
}) {
  const { copied, failed, copy } = useCopy();
  const copyLabel = copied ? "Скопировано" : "Копировать";
  return (
    <AgentDialog wide title={title} sub={sub} onClose={onClose}>
      {failed && <AdsNote tone="error">Браузер не дал скопировать. Выделите текст вручную.</AdsNote>}
      {text === null ? (
        <div className="mads-skeleton" role="status" aria-label="Загружаем текст" />
      ) : (
        <div className="magent-pre-wrap">
          <button
            type="button"
            className="magent-icon magent-pre__copy"
            data-copied={copied ? "true" : undefined}
            disabled={!text}
            title={copyLabel}
            aria-label={copyLabel}
            onClick={() => text && void copy(text)}
          >
            {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
          </button>
          <span className="sr-only" aria-live="polite">
            {copied ? "Скопировано" : ""}
          </span>
          <pre className="magent-pre" tabIndex={0}>
            {text}
          </pre>
        </div>
      )}
    </AgentDialog>
  );
}

export function useCopy() {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setState("done");
      setTimeout(() => setState((now) => (now === "done" ? "idle" : now)), 2000);
    } catch {
      setState("failed");
    }
  };
  return { copied: state === "done", failed: state === "failed", copy };
}
