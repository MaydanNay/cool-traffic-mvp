"use client";

import { useEffect, useState } from "react";
import { Bot, Settings, UserCog } from "lucide-react";
import AdminLogoutButton from "@/components/AdminLogoutButton";
import SiteThemeToggle from "@/components/SiteThemeToggle";
import {
  UI_SIDEBAR_EVENT,
  getClientSidebarCollapsed,
  saveClientSidebarCollapsed,
} from "@/lib/ui-sidebar";

export type AppNavKey =
  | "crm"
  | "chats"
  | "knowledge"
  | "audit"
  | "duplicates"
  | "settings";

export type SalesSidebarAccess = {
  crm: boolean;
  aiSeller: boolean;
  salesAudit: boolean;
  analytics?: boolean;
};

type NavItem = {
  key: AppNavKey;
  label: string;
  href: string;
  localTab?: "chats" | "knowledge" | "settings";
  adminOnly?: boolean;
};

const NAV_ITEMS: NavItem[] = [
  { key: "crm", label: "CRM", href: "/crm" },
  { key: "chats", label: "Диалоги с клиентами", href: "/sales?tab=chats", localTab: "chats" },
  { key: "knowledge", label: "AI-продавец", href: "/sales?tab=knowledge", localTab: "knowledge", adminOnly: true },
  { key: "audit", label: "AI-аудит продаж", href: "/crm/audit" },
  { key: "duplicates", label: "Дубли контактов", href: "/crm/duplicates", adminOnly: true },
  { key: "settings", label: "Настройки", href: "/sales?tab=settings", localTab: "settings", adminOnly: true },
];

const DEFAULT_SALES_ACCESS: SalesSidebarAccess = {
  crm: true,
  aiSeller: true,
  salesAudit: true,
  analytics: false,
};

/**
 * Компактные SVG-иконки 16x16 для пунктов левого меню.
 */
function NavIcon({ navKey }: { navKey: AppNavKey }) {
  switch (navKey) {
    case "crm":
      return (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0" aria-hidden>
          <rect x="2" y="2.5" width="3.2" height="11" stroke="currentColor" strokeWidth="1.5" />
          <rect x="6.4" y="2.5" width="3.2" height="7.5" stroke="currentColor" strokeWidth="1.5" />
          <rect x="10.8" y="2.5" width="3.2" height="5" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "chats":
      return (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0" aria-hidden>
          <path
            d="M2.5 3.2h11v7.6H6.2l-3.7 2.7v-2.7H2.5V3.2Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "knowledge":
      return <Bot size={16} strokeWidth={1.6} className="shrink-0" aria-hidden />;
    case "duplicates":
      return (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0" aria-hidden>
          <rect x="2" y="2" width="8.5" height="8.5" stroke="currentColor" strokeWidth="1.5" />
          <rect x="5.5" y="5.5" width="8.5" height="8.5" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "audit":
      return (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="shrink-0" aria-hidden>
          <path
            d="M8 1.8l5 2v4c0 3.2-2.1 5.4-5 6.4-2.9-1-5-3.2-5-6.4v-4l5-2Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M5.7 8.1l1.5 1.5 3.1-3.2"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "settings":
      return <Settings size={16} strokeWidth={1.6} className="shrink-0" aria-hidden />;
  }
}

function AdminShieldIcon() {
  return <UserCog size={16} strokeWidth={1.6} className="shrink-0" aria-hidden />;
}

function CollapseIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <rect x="2" y="2.5" width="12" height="11" stroke="currentColor" strokeWidth="1.5" />
      <path d="M5.5 2.5v11" stroke="currentColor" strokeWidth="1.5" />
      {collapsed ? (
        <path
          d="M8.2 6l2 2-2 2"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M10.2 6l-2 2 2 2"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/**
 * Левая панель продукта «Отдел продаж».
 * Поддерживает сворачивание/разворачивание с сохранением состояния в cookie `maydi_sidebar`
 * и показывает только подключённые подмодули (CRM / AI-продавец / AI-аудит продаж).
 */
export default function AppSidebar({
  activeKey,
  role = "admin",
  salesAccess = DEFAULT_SALES_ACCESS,
  showHubLink: _showHubLink = true,
  isPlatformAdmin = false,
  brandName = "maydi",
  onSelectLocalTab,
}: {
  activeKey: AppNavKey;
  role?: "admin" | "manager" | "viewer";
  salesAccess?: SalesSidebarAccess;
  showHubLink?: boolean;
  isPlatformAdmin?: boolean;
  brandName?: string;
  onSelectLocalTab?: (tab: "chats" | "knowledge" | "settings") => void;
}) {
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    setCollapsed(getClientSidebarCollapsed());
    function handleSidebarChange(event: Event) {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail === "boolean") {
        setCollapsed(detail);
      } else {
        setCollapsed(getClientSidebarCollapsed());
      }
    }
    window.addEventListener(UI_SIDEBAR_EVENT, handleSidebarChange);
    return () => {
      window.removeEventListener(UI_SIDEBAR_EVENT, handleSidebarChange);
    };
  }, []);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    saveClientSidebarCollapsed(next);
  }

  const visibleItems = NAV_ITEMS.filter((item) => {
    if (item.adminOnly && role !== "admin") return false;
    if (item.key === "crm" && !salesAccess.crm) return false;
    if ((item.key === "chats" || item.key === "knowledge") && !salesAccess.aiSeller) {
      return false;
    }
    if (item.key === "duplicates" && !salesAccess.crm) return false;
    if (item.key === "audit" && !salesAccess.salesAudit) return false;
    return true;
  });

  return (
    <>
      {/* Десктопная левая панель */}
      <aside
        className={`app-side hidden md:flex shrink-0 flex-col justify-between border-r border-[var(--tg-border)] bg-[var(--tg-bg)] transition-[width] duration-200 ${
          collapsed ? "w-14" : "w-56"
        }`}
      >
        <div>
          {collapsed ? (
            <div className="flex items-center justify-center border-b border-[var(--tg-border)] px-2 py-3">
              <button
                type="button"
                onClick={toggleCollapsed}
                title="Развернуть меню"
                aria-label="Развернуть меню"
                aria-expanded={false}
                className="flex h-8 w-8 items-center justify-center text-[var(--tg-hint)] transition-colors hover:bg-[var(--tg-input)] hover:text-[var(--tg-text)]"
              >
                <CollapseIcon collapsed />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 border-b border-[var(--tg-border)] px-3.5 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold tracking-tight text-[var(--tg-text)]">
                  Отдел продаж
                </div>
                <div className="truncate text-[11px] text-[var(--tg-hint)]">{brandName}</div>
              </div>
              <button
                type="button"
                onClick={toggleCollapsed}
                title="Свернуть меню"
                aria-label="Свернуть меню"
                aria-expanded={true}
                className="flex h-7 w-7 shrink-0 items-center justify-center text-[var(--tg-hint)] transition-colors hover:bg-[var(--tg-input)] hover:text-[var(--tg-text)]"
              >
                <CollapseIcon collapsed={false} />
              </button>
            </div>
          )}

          <nav aria-label="Отдел продаж" className="app-nav flex flex-col gap-0.5 p-2">
            {visibleItems.map((item) => {
              const active = item.key === activeKey;
              const cls = `app-nav__item flex w-full items-center ${
                collapsed ? "justify-center px-2 py-2.5" : "gap-2.5 px-3 py-2 text-left"
              } text-xs font-medium transition ${
                active
                  ? "bg-[var(--tg-button)] text-[var(--tg-button-text)]"
                  : "text-[var(--tg-text)] hover:bg-[var(--tg-input)]"
              }`;

              const content = (
                <>
                  <NavIcon navKey={item.key} />
                  {!collapsed ? <span className="min-w-0 truncate">{item.label}</span> : null}
                </>
              );

              if (item.localTab && onSelectLocalTab) {
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => onSelectLocalTab(item.localTab!)}
                    title={item.label}
                    aria-label={item.label}
                    aria-current={active ? "page" : undefined}
                    className={cls}
                  >
                    {content}
                  </button>
                );
              }

              return (
                <a
                  key={item.key}
                  href={item.href}
                  title={item.label}
                  aria-label={item.label}
                  aria-current={active ? "page" : undefined}
                  className={cls}
                >
                  {content}
                </a>
              );
            })}
          </nav>
        </div>

        {collapsed ? (
          <div className="flex flex-col items-center gap-1.5 border-t border-[var(--tg-border)] px-1.5 py-2.5">
            {isPlatformAdmin ? (
              <a
                href="/superadmin/workspaces"
                title="Админка"
                aria-label="Админка"
                className="flex h-8 w-8 items-center justify-center text-[var(--tg-hint)] transition hover:bg-[var(--tg-input)] hover:text-[var(--tg-text)]"
              >
                <AdminShieldIcon />
              </a>
            ) : null}
            <SiteThemeToggle />
            <AdminLogoutButton compact />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--tg-border)] px-3 py-2.5">
            {isPlatformAdmin ? (
              <a
                href="/superadmin/workspaces"
                className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-xs font-medium text-[var(--tg-hint)] transition hover:bg-[var(--tg-input)] hover:text-[var(--tg-text)]"
              >
                <AdminShieldIcon />
                <span className="truncate">Админка</span>
              </a>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-1">
              <SiteThemeToggle />
              <AdminLogoutButton />
            </div>
          </div>
        )}
      </aside>

      {/* Мобильная компактная навигация */}
      <div className="app-nav-m flex md:hidden items-center gap-1 overflow-x-auto border-b border-[var(--tg-border)] bg-[var(--tg-bg)] px-2 py-2 shrink-0">
        {visibleItems.map((item) => {
          const active = item.key === activeKey;
          const cls = `shrink-0 px-2.5 py-1.5 text-xs font-medium border border-[var(--tg-border)] ${
            active
              ? "bg-[var(--tg-button)] text-[var(--tg-button-text)]"
              : "bg-[var(--tg-input)] text-[var(--tg-hint)]"
          }`;
          if (item.localTab && onSelectLocalTab) {
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectLocalTab(item.localTab!)}
                aria-current={active ? "page" : undefined}
                className={cls}
              >
                {item.label}
              </button>
            );
          }
          return (
            <a key={item.key} href={item.href} aria-current={active ? "page" : undefined} className={cls}>
              {item.label}
            </a>
          );
        })}
        <div className="ml-auto shrink-0">
          <SiteThemeToggle />
        </div>
      </div>
    </>
  );
}
