"use client";

import Link from "next/link";
import BrandLogo from "@/components/BrandLogo";
import { useBrand } from "@/components/BrandProvider";
import { brandHome } from "@/lib/brand";

/** Логотип в меню раздела: ведёт к выбору продукта. */
export default function HomeLogo({ dot, link = true }: { dot?: "before" | "after"; link?: boolean }) {
  const brand = useBrand();
  const logo = <BrandLogo brand={brand} dot={dot} />;
  if (!link) return <span className="mcat-logo">{logo}</span>;
  const href = brandHome(brand);
  return (
    <Link
      href={href}
      className="mcat-logo"
      aria-label={href === "/?hub=1" ? `${brand.name}, все продукты` : `${brand.name}, на главную`}
    >
      {logo}
    </Link>
  );
}
