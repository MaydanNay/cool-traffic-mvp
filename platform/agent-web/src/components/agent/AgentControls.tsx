import type { InputHTMLAttributes } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";

export function Switch({
  checked,
  disabled,
  label,
  title,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  title?: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="magent-switch"
    />
  );
}

/** Сохранить и отменить: активны, только если есть что сохранять. */
export function SaveRow({
  dirty,
  saving,
  onSave,
  onCancel,
  label = "Сохранить",
}: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onCancel?: () => void;
  label?: string;
}) {
  return (
    <div className="maudit-row magent-save">
      <button
        type="button"
        className={`mcat-btn ${dirty ? "mcat-btn--primary" : "mcat-btn--quiet"}`}
        disabled={!dirty || saving}
        onClick={onSave}
      >
        {saving && <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />}
        {saving ? "Сохраняем…" : label}
      </button>
      {dirty && onCancel && (
        <button type="button" className="mcat-btn mcat-btn--quiet" disabled={saving} onClick={onCancel}>
          Отменить правки
        </button>
      )}
    </div>
  );
}

export function LoadFailed({ what, error, onRetry }: { what: string; error: string; onRetry: () => void }) {
  return (
    <div className="maudit-stack">
      <AdsNote tone="error">
        {what} {error}
      </AdsNote>
      <div>
        <button type="button" className="mcat-btn mcat-btn--quiet" onClick={onRetry}>
          <RefreshCw size={16} aria-hidden="true" /> Повторить
        </button>
      </div>
    </div>
  );
}

export function formatBytes(n: number | null | undefined): string {
  if (!n || n <= 0) return "0 Б";
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} КБ`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(".", ",").replace(",0", "")} МБ`;
}

/** Числовое поле. Пустое хранится как NaN, чтобы его можно было очистить и ввести заново. */
export function NumberInput({
  value,
  onChange,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <input
      min={0}
      className="mcat-input"
      {...rest}
      type="number"
      value={Number.isFinite(value) ? value : ""}
      onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))}
    />
  );
}
