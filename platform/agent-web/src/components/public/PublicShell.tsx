import type { ReactNode } from "react";
import { medeo } from "@/app/catalog/font";
import "@/app/public.css";

/** Светлая страница для клиента: карточка по центру, длинное содержимое листается. */
export default function PublicShell({
  narrow = false,
  wide = false,
  progress,
  foot,
  children,
}: {
  narrow?: boolean;
  wide?: boolean;
  /** Доля пройденного, 0–100 */
  progress?: number;
  foot?: string;
  children: ReactNode;
}) {
  const cardClass = narrow
    ? "mpub-card mpub-card--narrow"
    : wide
      ? "mpub-card mpub-card--wide"
      : "mpub-card";
  return (
    <main className={`mpub ${medeo.variable}`}>
      <div className={cardClass}>
        {progress !== undefined && (
          <div className="mpub-progress" aria-hidden="true">
            <i style={{ width: `${progress}%` }} />
          </div>
        )}
        <div className="mpub-body">{children}</div>
      </div>
      {foot && <p className="mpub-foot">{foot}</p>}
    </main>
  );
}

export function PublicMessage({ title, text }: { title: string; text: string }) {
  return (
    <PublicShell narrow>
      <div className="mpub-text">
        <h1>{title}</h1>
        <p>{text}</p>
      </div>
    </PublicShell>
  );
}
