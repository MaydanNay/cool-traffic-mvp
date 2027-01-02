/** Текстовое поле формы инструмента. */
export default function ToolField({
  id,
  label,
  value,
  onChange,
  placeholder,
  maxLength = 120,
  rows,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  /** Задано: поле на несколько строк */
  rows?: number;
}) {
  const Tag = rows ? "textarea" : "input";
  return (
    <div>
      <label className="mcat-label" htmlFor={id}>
        {label}
      </label>
      <Tag
        id={id}
        rows={rows}
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="mcat-input"
      />
    </div>
  );
}

export function ToolChips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ id: T; label: string }>;
  value: T | null;
  onChange: (id: T) => void;
}) {
  return (
    <div role="group" aria-label={label}>
      <span className="mcat-label">{label}</span>
      <div className="mtool-chips">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            className="mcat-btn mcat-btn--quiet mcat-btn--sm"
            aria-pressed={value === o.id}
            onClick={() => onChange(o.id)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}
