"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import AdminLogoutButton from "@/components/AdminLogoutButton";
import HomeLogo from "@/components/HomeLogo";
import SiteThemeToggle from "@/components/SiteThemeToggle";

export type SectionLink = { href: string; label: string };

/** На телефоне меню листается вбок: показываем открытый раздел. */
const showActive = (el: HTMLElement | null) => {
  const nav = el?.parentElement;
  if (el && nav) nav.scrollLeft += el.getBoundingClientRect().right - nav.getBoundingClientRect().right;
};

/** Шапка раздела: логотип, меню, выход. */
export default function SectionHeader({
  label,
  links,
  active,
  extra,
}: {
  label: string;
  links: readonly SectionLink[];
  active: string;
  /** Кнопки перед выходом */
  extra?: ReactNode;
}) {
  return (
    <header className="mcat-header mads-header">
      <div className="mcat-header__bar">
        <HomeLogo />
        <nav className="mads-nav" aria-label={label}>
          {links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              ref={link.href === active ? showActive : undefined}
              aria-current={link.href === active ? "page" : undefined}
            >
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="mads-header__side">
          <SiteThemeToggle />
          {extra}
          <AdminLogoutButton />
        </div>
      </div>
    </header>
  );
}
