"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { PanelLeft, type LucideIcon } from "lucide-react";
import AdminLogoutButton from "@/components/AdminLogoutButton";
import SiteThemeToggle from "@/components/SiteThemeToggle";
import { UI_SIDEBAR_EVENT, getClientSidebarCollapsed, saveClientSidebarCollapsed } from "@/lib/ui-sidebar";

export type SideMenuItem = {
  key: string;
  label: string;
  icon: LucideIcon;
  count?: number;
  /** Ссылка на страницу. Без неё пункт работает как вкладка через onSelect. */
  href?: string;
};

function subscribe(onChange: () => void) {
  window.addEventListener(UI_SIDEBAR_EVENT, onChange);
  return () => window.removeEventListener(UI_SIDEBAR_EVENT, onChange);
}

/** Левое меню на ПК. Свёрнутость общая для всех разделов. На узком экране вместо него шапка. */
export default function SideMenu({
  label,
  logo,
  items,
  active,
  onSelect,
  fixed = false,
  extra,
}: {
  label: string;
  logo: ReactNode;
  items: readonly SideMenuItem[];
  active: string;
  onSelect?: (key: string) => void;
  /** Закреплено у края, страница отступает сама (см. .mads-side--fixed) */
  fixed?: boolean;
  /** Кнопки рядом с выходом */
  extra?: ReactNode;
}) {
  const collapsed = useSyncExternalStore(subscribe, getClientSidebarCollapsed, () => false);
  const toggleLabel = collapsed ? "Развернуть меню" : "Свернуть меню";

  return (
    <aside className={`mads-side ${fixed ? "mads-side--fixed" : ""}`} data-collapsed={collapsed}>
      <div className="mads-side__top">
        {!collapsed && logo}
        <button
          type="button"
          onClick={() => saveClientSidebarCollapsed(!collapsed)}
          title={toggleLabel}
          aria-label={toggleLabel}
          aria-expanded={!collapsed}
          className="mads-side__toggle"
        >
          <PanelLeft size={18} aria-hidden="true" />
        </button>
      </div>
      <nav aria-label={label}>
        {items.map(({ key, label: text, icon: Icon, count, href }) => {
          const props = {
            title: collapsed ? text : undefined,
            "aria-label": count ? `${text}: ${count}` : text,
            "aria-current": active === key ? ("page" as const) : undefined,
            className: "mads-side__item",
          };
          const content = (
            <>
              <Icon size={18} aria-hidden="true" />
              {!collapsed && <span>{text}</span>}
              {count ? <small>{count}</small> : null}
            </>
          );
          return href ? (
            <Link key={key} href={href} {...props}>
              {content}
            </Link>
          ) : (
            <button key={key} type="button" onClick={() => onSelect?.(key)} {...props}>
              {content}
            </button>
          );
        })}
      </nav>
      <div className="mads-side__foot">
        <AdminLogoutButton compact={collapsed} />
        <SiteThemeToggle />
        {extra}
      </div>
    </aside>
  );
}
