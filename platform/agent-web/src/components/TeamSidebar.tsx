"use client";

import { CalendarDays, ListChecks, MessagesSquare, Users, type LucideIcon } from "lucide-react";
import HomeLogo from "@/components/HomeLogo";
import SideMenu from "@/components/SideMenu";

export type TeamTab = "digests" | "tasks" | "rhythm" | "team";
export type TeamTabItem = { key: TeamTab; label: string; count?: number };

const ICONS: Record<TeamTab, LucideIcon> = {
  digests: CalendarDays,
  tasks: ListChecks,
  rhythm: MessagesSquare,
  team: Users,
};

/** Левое меню «Управления командой». На узком экране вместо него вкладки. */
export default function TeamSidebar({
  tabs,
  active,
  onSelect,
  showHubLink,
}: {
  tabs: TeamTabItem[];
  active: TeamTab;
  onSelect: (tab: TeamTab) => void;
  showHubLink: boolean;
}) {
  return (
    <SideMenu
      label="Управление командой"
      logo={<HomeLogo dot="after" link={showHubLink} />}
      items={tabs.map((tab) => ({ ...tab, icon: ICONS[tab.key] }))}
      active={active}
      onSelect={(key) => onSelect(key as TeamTab)}
    />
  );
}
