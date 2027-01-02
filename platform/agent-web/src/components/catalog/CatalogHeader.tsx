import Link from "next/link";
import type { ReactNode } from "react";
import SiteThemeToggle from "@/components/SiteThemeToggle";

export const CATALOG_NAV: ReadonlyArray<{ href: string; label: string }> = [
  { href: "/catalog#bundles", label: "Полные решения" },
  { href: "/catalog#solutions", label: "Собрать своё" },
  { href: "/catalog#process", label: "Как запускаем" },
  { href: "/training", label: "Обучение" },
  { href: "/catalog#faq", label: "Вопросы" },
];

export default function CatalogHeader({
  nav = CATALOG_NAV,
  children,
}: {
  nav?: ReadonlyArray<{ href: string; label: string }>;
  children: ReactNode;
}) {
  return (
    <header className="mcat-header">
      <div className="mcat-header__bar">
        <Link href="/catalog" className="mcat-logo">
          <span>.</span>maydi
        </Link>
        <nav className="mcat-nav" aria-label="Разделы сайта">
          {nav.map((item) => (
            <Link key={item.href} href={item.href}>
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="mcat-header__actions">
          <SiteThemeToggle />
          {children}
        </div>
      </div>
    </header>
  );
}
