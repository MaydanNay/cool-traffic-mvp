"use client";

import { useState, type RefObject } from "react";
import { formatAmount } from "@/lib/ads-format";
import { parseDealAmount } from "@/lib/deal-amount";
import { useDialog } from "@/lib/use-dialog";

type AmountDeal = { id: string; title: string; amount: number; currency: string; stage: string };
/** Возвращает текст ошибки или null, если сохранилось. */
type Save = (amount: number) => Promise<string | null>;

const draftOf = (deal: AmountDeal) =>
  deal.amount > 0 ? new Intl.NumberFormat("ru-RU").format(deal.amount) : "";

function useAmount(deal: AmountDeal, onSave: Save) {
  const [draft, setDraft] = useState(draftOf(deal));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const amount = parseDealAmount(draft);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (amount === null) {
      setError("Введите сумму больше нуля, например 150 000");
      return;
    }
    setBusy(true);
    setError((await onSave(amount)) ?? "");
    setBusy(false);
  };
  const change = (value: string) => {
    setDraft(value);
    setError("");
  };
  return { draft, change, error, busy, amount, submit };
}

/** Спрашивает сумму при переводе сделки в «Успешно»: без неё продажа дала бы нулевой доход. */
export function DealWonDialog({
  deal,
  onSave,
  onClose,
  returnFocusTo,
}: {
  deal: AmountDeal;
  onSave: Save;
  onClose: () => void;
  returnFocusTo?: RefObject<HTMLElement | null>;
}) {
  const { draft, change, error, busy, amount, submit } = useAmount(deal, onSave);
  const dialogRef = useDialog<HTMLFormElement>(true, busy ? null : onClose, returnFocusTo);
  return (
    <div
      className="mcrm-scrim mcrm-scrim--center"
      role="presentation"
      onClick={() => !busy && onClose()}
    >
      <form
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="deal-won-title"
        onSubmit={(e) => void submit(e)}
        onClick={(e) => e.stopPropagation()}
        className="mcrm-dialog mcrm-dialog--sm"
      >
        <div className="mcrm-top">
          <div>
            <h2 id="deal-won-title">Сколько заплатил клиент?</h2>
            <p className="mcrm-sub">{deal.title}</p>
          </div>
        </div>
        <div>
          <label htmlFor="deal-won-amount" className="mcat-label">
            Сумма, ₸
          </label>
          <input
            id="deal-won-amount"
            data-autofocus
            inputMode="decimal"
            autoComplete="off"
            value={draft}
            disabled={busy}
            onChange={(e) => change(e.target.value)}
            placeholder="150 000"
            aria-invalid={Boolean(error)}
            aria-describedby="deal-won-hint"
            className="mcat-input"
          />
          <p
            id="deal-won-hint"
            role={error ? "alert" : undefined}
            className={`mcrm-hint ${error ? "is-error" : ""}`}
          >
            {error || (amount === null ? "Попадёт в доход и ROAS рекламы" : `Запишем ${formatAmount(amount, "KZT")}`)}
          </p>
        </div>
        <div className="mcrm-foot">
          <button type="button" disabled={busy} onClick={onClose} className="mcat-btn mcat-btn--quiet">
            Отмена
          </button>
          <button type="submit" disabled={busy} className="mcat-btn mcat-btn--primary">
            {busy ? "Сохраняю…" : "Закрыть сделку"}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Сумма в карточке сделки. Чтобы поле обновлялось вместе со сделкой, передавайте key с её суммой. */
export function DealAmountField({ deal, disabled, onSave }: { deal: AmountDeal; disabled: boolean; onSave: Save }) {
  const { draft, change, error, busy, amount, submit } = useAmount(deal, onSave);
  const missing = deal.stage === "won" && !(deal.amount > 0);
  return (
    <form onSubmit={(e) => void submit(e)}>
      <label htmlFor="deal-amount" className="mcat-label">
        Сумма, {deal.currency === "KZT" ? "₸" : deal.currency}
      </label>
      <div className="mcrm-line">
        <input
          id="deal-amount"
          inputMode="decimal"
          autoComplete="off"
          value={draft}
          disabled={disabled || busy}
          onChange={(e) => change(e.target.value)}
          placeholder="Не указана"
          aria-invalid={Boolean(error)}
          className="mcat-input"
        />
        {!disabled && draft !== draftOf(deal) && amount !== deal.amount && (
          <button type="submit" disabled={busy} className="mcat-btn mcat-btn--primary">
            {busy ? "Сохраняю…" : "Сохранить"}
          </button>
        )}
      </div>
      {(error || missing) && (
        <p role={error ? "alert" : undefined} className="mcrm-hint is-error">
          {error || "Без суммы доход от этой продажи в рекламе будет 0"}
        </p>
      )}
    </form>
  );
}
