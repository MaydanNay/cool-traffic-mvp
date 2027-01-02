"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Check, X } from "lucide-react";
import { catalogCopy } from "@/lib/catalog-copy";
import { isPointInRect } from "@/lib/point-in-rect";
import type { ServiceCatalogItem } from "@/lib/service-catalog";

export default function CatalogLeadForm({
  selectedItems,
  initialPackage,
  variant = "inline",
  sourcePage = "catalog",
  heading,
  lead,
  companyLabel = "Компания или ниша",
  companyPlaceholder = "Например, стоматология",
  commentLabel = "Задача",
  commentPlaceholder = "Что хотите автоматизировать?",
  submitLabel = "Отправить",
  onClearPackage,
  onSuccess,
  onClose,
}: {
  selectedItems: ServiceCatalogItem[];
  initialPackage?: string;
  variant?: "inline" | "modal";
  sourcePage?: "catalog" | "training";
  heading?: string;
  lead?: string;
  companyLabel?: string;
  companyPlaceholder?: string;
  commentLabel?: string;
  commentPlaceholder?: string;
  submitLabel?: string;
  onClearPackage?: () => void;
  onSuccess?: () => void;
  onClose?: () => void;
}) {
  const [name, setName] = useState("");
  const [contact, setContact] = useState("");
  const [company, setCompany] = useState("");
  const [comment, setComment] = useState("");
  const [website, setWebsite] = useState(""); // honeypot
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const formId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  // showModal сам удерживает фокус внутри окна и закрывает его по Esc.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // Закрываем само окно, а не убираем его из разметки: тогда браузер вернёт фокус
  // на кнопку, которая его открыла. Родитель узнает о закрытии через onClose.
  const closeDialog = () => dialogRef.current?.close();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (name.trim().length < 2) {
      setError("Укажите ваше имя.");
      return;
    }
    if (contact.trim().length < 4) {
      setError("Укажите телефон, WhatsApp или @telegram для связи.");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/public/catalog-lead", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          contact: contact.trim(),
          company: company.trim() || undefined,
          comment: comment.trim() || undefined,
          packageName: initialPackage || undefined,
          selectedIds: selectedItems.map((item) => item.id),
          sourcePage,
          website,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(json.error || "Не удалось отправить заявку. Попробуйте позже.");
        return;
      }
      setSubmitted(true);
      setName("");
      setContact("");
      setCompany("");
      setComment("");
      onSuccess?.();
    } catch {
      setError("Ошибка сети. Проверьте соединение и попробуйте снова.");
    } finally {
      setBusy(false);
    }
  };

  const field = (
    key: string,
    label: string,
    value: string,
    onChange: (value: string) => void,
    placeholder: string,
    options: { required?: boolean; autoComplete?: string; full?: boolean } = {}
  ) => (
    <div className={options.full ? "is-full" : undefined}>
      <label htmlFor={`${formId}-${key}`} className="mcat-label">
        {label}
      </label>
      <input
        id={`${formId}-${key}`}
        type="text"
        className="mcat-input"
        required={options.required}
        autoComplete={options.autoComplete}
        maxLength={120}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
      />
    </div>
  );

  const formCard = (
    <div className="mcat-form">
      {variant === "modal" && onClose && (
        <button type="button" onClick={closeDialog} aria-label="Закрыть окно заявки" className="mcat-close">
          <X size={20} aria-hidden="true" />
        </button>
      )}

      {submitted ? (
        <div className="mcat-done" role="status">
          <span className="mcat-icon">
            <Check size={24} aria-hidden="true" />
          </span>
          <h3>Заявка принята</h3>
          <p>
            Скоро свяжемся с вами.
          </p>
          <div className="mcat-done__actions">
            <button type="button" onClick={() => setSubmitted(false)} className="mcat-btn mcat-btn--quiet">
              Отправить ещё заявку
            </button>
            {variant === "modal" && onClose && (
              <button type="button" onClick={closeDialog} className="mcat-btn mcat-btn--primary">
                Закрыть
              </button>
            )}
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)}>
          <h3>{heading ?? (variant === "modal" ? "Запросить демо" : "Оставить заявку")}</h3>
          <p className="mcat-form__lead">
            {lead ?? "Рассчитаем стоимость и покажем демо за 15 минут."}
          </p>

          {(initialPackage || selectedItems.length > 0) && (
            <div className="mcat-chips">
              {initialPackage && (
                <span className="mcat-chip mcat-chip--accent">
                  Формат: {initialPackage}
                  {onClearPackage && (
                    <button type="button" onClick={onClearPackage} aria-label="Убрать выбранный формат">
                      <X size={14} aria-hidden="true" />
                    </button>
                  )}
                </span>
              )}
              {selectedItems.map((item) => (
                <span key={item.id} className="mcat-chip">
                  {catalogCopy(item).title}
                </span>
              ))}
            </div>
          )}

          {/* Скрытое honeypot-поле от ботов */}
          <div className="hidden" aria-hidden="true">
            <label>
              Website
              <input
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </label>
          </div>

          <div className="mcat-form__grid">
            {field("name", "Ваше имя *", name, setName, "Например, Айгерим", {
              required: true,
              autoComplete: "name",
            })}
            {field("contact", "Телефон или Telegram *", contact, setContact, "+7 701 123 45 67", {
              required: true,
            })}
            {field("company", companyLabel, company, setCompany, companyPlaceholder, {
              autoComplete: "organization",
              full: true,
            })}
            <div className="is-full">
              <label htmlFor={`${formId}-comment`} className="mcat-label">
                {commentLabel}
              </label>
              <textarea
                id={`${formId}-comment`}
                className="mcat-input"
                rows={3}
                maxLength={1500}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={commentPlaceholder}
              />
            </div>
          </div>

          {error && (
            <div className="mcat-error" role="alert">
              {error}
            </div>
          )}

          <div className="mcat-form__foot">
            <span>Ответим в рабочее время</span>
            <button type="submit" disabled={busy} className="mcat-btn mcat-btn--primary">
              {busy ? "Отправляем…" : submitLabel}
            </button>
          </div>
        </form>
      )}
    </div>
  );

  if (variant === "modal") {
    return (
      <dialog
        ref={dialogRef}
        className="mcat-dialog"
        aria-label="Заявка на подключение"
        onClose={onClose}
        onMouseDown={(e) => {
          // Полоса прокрутки окна даёт тот же target, что и фон, поэтому сверяем координаты.
          if (e.target !== e.currentTarget) return;
          if (isPointInRect(e, e.currentTarget.getBoundingClientRect())) return;
          e.preventDefault(); // иначе нажатие сразу уведёт возвращённый фокус
          closeDialog();
        }}
      >
        {formCard}
      </dialog>
    );
  }

  return formCard;
}
