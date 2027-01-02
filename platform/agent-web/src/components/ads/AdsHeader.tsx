"use client";

import { ChartColumn, ListChecks, Megaphone, ScanSearch, SlidersHorizontal } from "lucide-react";
import HomeLogo from "@/components/HomeLogo";
import SectionHeader from "@/components/SectionHeader";
import SideMenu from "@/components/SideMenu";

const LINKS = [
  { href: "/ads/campaigns", label: "Кампании", icon: Megaphone, viewer: true },
  { href: "/ads", label: "Пульт", icon: SlidersHorizontal, viewer: true },
  { href: "/analytics", label: "Аналитика и CAPI", icon: ChartColumn, viewer: true },
  { href: "/ads/audit", label: "AI-аудит", icon: ScanSearch, viewer: false },
  { href: "/ads/quizzes", label: "Квизы", icon: ListChecks, viewer: false },
] as const;

/** Меню раздела рекламы: на ПК слева, на узком экране шапкой. Аудит и квизы роли viewer недоступны. */
export default function AdsHeader({
  active,
  canEdit = true,
  analyticsEnabled = true,
}: {
  active: (typeof LINKS)[number]["href"];
  canEdit?: boolean;
  analyticsEnabled?: boolean;
}) {
  const links = LINKS.filter(
    (link) => (canEdit || link.viewer) && (link.href !== "/analytics" || analyticsEnabled)
  );
  return (
    <>
      <SideMenu
        fixed
        label="Раздел рекламы"
        logo={<HomeLogo />}
        items={links.map((link) => ({ ...link, key: link.href }))}
        active={active}
      />
      <SectionHeader label="Раздел рекламы" links={links} active={active} />
    </>
  );
}
