"use client";

import { useCallback, useEffect, useState } from "react";
import { MessageSquare } from "lucide-react";
import AdminConsultantChat from "@/components/AdminConsultantChat";
import AdminConsultantSettings from "@/components/AdminConsultantSettings";
import AdminInbox from "@/components/AdminInbox";
import AdminKnowledgeBase from "@/components/AdminKnowledgeBase";
import AppSidebar, { type SalesSidebarAccess } from "@/components/AppSidebar";

type Tab = "settings" | "knowledge" | "chats";

const TAB_STORAGE_KEY = "agent_console_tab";
const CHAT_COLLAPSED_KEY = "agent_console_test_chat_collapsed";

function normalizeTab(value: string | null | undefined): Tab | null {
  if (value === "settings" || value === "knowledge" || value === "chats") return value;
  return null;
}

function readTabFromLocation(): Tab {
  if (typeof window === "undefined") return "chats";
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("tab");
    const urlTab = normalizeTab(fromUrl);
    if (urlTab) return urlTab;
    if (params.get("conversationId")) return "chats";
    const fromStore = window.localStorage.getItem(TAB_STORAGE_KEY);
    const storeTab = normalizeTab(fromStore);
    if (storeTab) return storeTab;
  } catch {
    /* ignore */
  }
  return "chats";
}

function persistTab(next: Tab) {
  try {
    window.localStorage.setItem(TAB_STORAGE_KEY, next);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* ignore */
  }
}

/** Раздел листается внутри себя: без фокуса PageDown и стрелки не работают. */
const focusPane = (el: HTMLElement | null) => el?.focus({ preventScroll: true });

export default function AdminConsultantPanel({
  role = "admin",
  isWorkspaceAdmin,
  salesAccess,
  showHubLink = true,
  isPlatformAdmin = false,
  brandName = "maydi",
}: {
  role?: "admin" | "manager" | "viewer";
  isWorkspaceAdmin?: boolean;
  salesAccess?: SalesSidebarAccess;
  showHubLink?: boolean;
  isPlatformAdmin?: boolean;
  brandName?: string;
}) {
  const [tab, setTabState] = useState<Tab>("chats");
  const [ready, setReady] = useState(false);
  const [chatCollapsed, setChatCollapsedState] = useState(false);

  useEffect(() => {
    let initial = readTabFromLocation();
    if (salesAccess && !salesAccess.aiSeller && initial !== "settings") {
      initial = "settings";
    }
    if (role !== "admin" && (initial === "settings" || initial === "knowledge")) {
      initial = "chats";
    }
    setTabState(initial);
    persistTab(initial);
    try {
      const stored = window.localStorage.getItem(CHAT_COLLAPSED_KEY);
      // На телефоне и планшете чат закрывает настройки, поэтому сначала свёрнут
      setChatCollapsedState(stored ? stored === "1" : window.innerWidth < 1200);
    } catch {
      /* ignore */
    }
    setReady(true);
  }, [role, salesAccess]);

  const setTab = useCallback(
    (next: Tab) => {
      if (role !== "admin" && (next === "settings" || next === "knowledge")) {
        setTabState("chats");
        persistTab("chats");
        return;
      }
      setTabState(next);
      persistTab(next);
    },
    [role]
  );

  const setChatCollapsed = useCallback((next: boolean) => {
    setChatCollapsedState(next);
    try {
      window.localStorage.setItem(CHAT_COLLAPSED_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, []);

  if (!ready) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-[var(--tg-hint)]">
        Загрузка…
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden max-md:flex-col">
      <AppSidebar
        activeKey={tab}
        role={role}
        salesAccess={salesAccess}
        showHubLink={showHubLink}
        isPlatformAdmin={isPlatformAdmin}
        brandName={brandName}
        onSelectLocalTab={setTab}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {tab === "chats" || (role !== "admin" && (tab === "knowledge" || tab === "settings")) ? (
          <AdminInbox
            canWrite={role !== "viewer"}
            isAdmin={isWorkspaceAdmin ?? role === "admin"}
          />
        ) : (
          <div className="maudit mteam magent">
            <div key={tab} ref={focusPane} tabIndex={-1} className="maudit-page">
              <div className="maudit-wrap magent-wrap">
                {tab === "knowledge" ? (
                  <AdminKnowledgeBase />
                ) : (
                  <>
                    <div className="maudit-head">
                      <h1>Настройки</h1>
                    </div>
                    <AdminConsultantSettings section="system" />
                  </>
                )}
              </div>
            </div>
            {/* Свёрнутый чат остаётся на странице, чтобы переписка не пропала */}
            <aside className="magent-aside" data-collapsed={chatCollapsed} aria-label="Тест-чат">
              <button type="button" className="magent-aside__open" onClick={() => setChatCollapsed(false)}>
                <MessageSquare size={18} aria-hidden="true" /> <span>Тест-чат</span>
              </button>
              <AdminConsultantChat onCollapse={() => setChatCollapsed(true)} />
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
