"use client";

import { Building2, Presentation, SlidersHorizontal } from "lucide-react";
import HomeLogo from "@/components/HomeLogo";
import SectionHeader from "@/components/SectionHeader";
import SideMenu from "@/components/SideMenu";

const LINKS = [
  { href: "/superadmin/workspaces", label: "Рабочие пространства", icon: SlidersHorizontal, platformOnly: true },
  { href: "/superadmin/profile", label: "Профиль клиента", icon: Building2, platformOnly: true },
  { href: "/sales/kp", label: "Для продажи", icon: Presentation, platformOnly: false },
] as const;

export type SuperadminHref =
  | (typeof LINKS)[number]["href"]
  | "/sales/scripts"
  | "/sales/sandbox";

/** Меню инструментов платформы: на ПК слева, на узком экране шапкой. */
export default function SuperadminHeader({
  active,
  isPlatformAdmin = true,
}: {
  active: SuperadminHref;
  isPlatformAdmin?: boolean;
}) {
  const normalizedActive =
    active === "/sales/scripts" || active === "/sales/sandbox" ? "/sales/kp" : active;
  const visibleLinks = isPlatformAdmin ? LINKS : LINKS.filter((link) => !link.platformOnly);

  return (
    <>
      <SideMenu
        fixed
        label="Инструменты платформы"
        logo={<HomeLogo />}
        items={visibleLinks.map(({ href, label, icon }) => ({ key: href, href, label, icon }))}
        active={normalizedActive}
      />
      <SectionHeader
        label="Инструменты платформы"
        links={visibleLinks.map(({ href, label }) => ({ href, label }))}
        active={normalizedActive}
      />
    </>
  );
}
