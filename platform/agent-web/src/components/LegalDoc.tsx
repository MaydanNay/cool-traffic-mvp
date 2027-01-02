import type { ReactNode } from "react";
import Link from "next/link";
import { resolveBrandForHost } from "@/lib/brand";
import { medeo } from "@/app/catalog/font";
import "@/app/public.css";

const NAV = [
  { href: "/privacy", label: "Конфиденциальность" },
  { href: "/terms", label: "Соглашение" },
  { href: "/data-deletion", label: "Удаление данных" },
] as const;

export type LegalBrand = {
  isAipro: boolean;
  operator: string;
  product: string;
  headerLabel: string;
  origin: string;
  hostLabel: string;
  email: string;
};

/** Возвращает бренд и контакты юридических документов по домену запроса. */
export function resolveLegalBrand(host: string | null | undefined): LegalBrand {
  const brand = resolveBrandForHost(host);
  if (brand.key === "aipro") {
    return {
      isAipro: true,
      operator: "AI Pro School",
      product: "AI Pro School Agent",
      headerLabel: "AI Pro School · Agent",
      origin: "https://agent.ai-pro-school.kz",
      hostLabel: "agent.ai-pro-school.kz",
      email: "ai.pro.school@gmail.com",
    };
  }
  return {
    isAipro: false,
    operator: "MayDi",
    product: "MayDi",
    headerLabel: "MayDi",
    origin: "https://maydi.net",
    hostLabel: "maydi.net",
    email: "donttouchegoista@gmail.com",
  };
}

export function LegalDoc(props: {
  href: (typeof NAV)[number]["href"];
  title: string;
  updatedAt: string;
  headerLabel?: string;
  email?: string;
  children: ReactNode;
}) {
  const headerLabel = props.headerLabel ?? "MayDi";
  const email = props.email ?? "donttouchegoista@gmail.com";

  return (
    <main className={`mpub ${medeo.variable}`}>
      <div className="mpub-card mpub-card--doc">
        <div className="mpub-body mpub-doc">
          <header>
            <p className="mpub-note">{headerLabel}</p>
            <h1>{props.title}</h1>
            <p className="mpub-note">Обновлено: {props.updatedAt}</p>
            <nav aria-label="Документы">
              {NAV.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={item.href === props.href ? "page" : undefined}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </header>
          <article>{props.children}</article>
          <footer>
            <p>
              Контакт по вопросам данных: <a href={`mailto:${email}`}>{email}</a>
            </p>
            <Link href="/login">Вход в консоль</Link>
          </footer>
        </div>
      </div>
    </main>
  );
}
