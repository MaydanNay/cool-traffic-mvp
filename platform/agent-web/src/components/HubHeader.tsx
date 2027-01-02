import Link from "next/link";
import AdminLogoutButton from "@/components/AdminLogoutButton";
import BrandLogo from "@/components/BrandLogo";
import SiteThemeToggle from "@/components/SiteThemeToggle";
import type { BrandConfig } from "@/lib/brand";

/** Шапка главной и общих разделов: интеграции, каталог, доступы. */
export default function HubHeader({
  brand,
  userEmail,
  isAdmin,
  isPlatformAdmin,
  active,
}: {
  brand: BrandConfig;
  userEmail: string;
  isAdmin: boolean;
  isPlatformAdmin: boolean;
  active?: "/integrations" | "/superadmin/workspaces";
}) {
  const links = [
    { href: "/integrations", label: "Интеграции", show: isAdmin || isPlatformAdmin },
    { href: "/catalog", label: "Каталог", show: brand.key !== "client" },
    { href: "/superadmin/workspaces", label: "Модули и доступы", show: isPlatformAdmin },
  ];
  return (
    <header className="mcat-header mads-header">
      <div className="mcat-header__bar">
        <Link href="/?hub=1" className="mcat-logo" aria-label={`${brand.name}, все продукты`}>
          <BrandLogo brand={brand} />
        </Link>
        <nav className="mads-nav mhub-nav" aria-label="Разделы">
          {links
            .filter((link) => link.show)
            .map((link) => (
              <Link key={link.href} href={link.href} aria-current={link.href === active ? "page" : undefined}>
                {link.label}
              </Link>
            ))}
        </nav>
        <span className="mhub-mail" title={userEmail}>
          {userEmail}
        </span>
        <div className="mads-header__side">
          <SiteThemeToggle />
          <AdminLogoutButton />
        </div>
      </div>
    </header>
  );
}
