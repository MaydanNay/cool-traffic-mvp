import type { ReactNode } from "react";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import AdsDenied from "@/components/ads/AdsDenied";
import SuperadminHeader from "@/components/SuperadminHeader";
import { medeo } from "@/app/catalog/font";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { getClientBrand } from "@/lib/brand";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import { canConfigureConsole, getWorkspaceProductAccess, resolveUserWorkspace } from "@/lib/product-access";
import { DEFAULT_WORKSPACE_ID } from "@/lib/workspace-modules";
import "@/app/catalog/catalog.css";
import "@/app/ads/ads.css";
import "@/app/crm/digests/team.css";
import "@/app/crm/audit/audit.css";
import "@/app/sales/sales.css";
import "@/app/sales/agent.css";
import "@/app/ads/tool.css";
import "@/app/sales/tools.css";
import "@/app/superadmin/superadmin.css";

const LINKS = [
  { href: "/sales/kp", label: "Конструктор КП", adminOnly: false },
  { href: "/sales/scripts", label: "Скрипты", adminOnly: false },
  { href: "/sales/sandbox", label: "Песочница", adminOnly: true },
] as const;

/** Инструмент отдела продаж: проверка доступа, шапка и заголовок. */
export default async function SalesToolPage({
  href,
  title,
  sub,
  children,
}: {
  href: (typeof LINKS)[number]["href"];
  title: string;
  sub: string;
  children: ReactNode;
}) {
  if (getClientBrand()) notFound(); // КП, скрипты и песочница написаны под продажу услуг maydi
  if (!isAnyAdminAuthConfigured()) {
    return (
      <Shell>
        <AdsDenied text="Вход не настроен: на сервере не заданы данные администратора." />
      </Shell>
    );
  }

  const session = verifyPasswordSessionToken((await cookies()).get(AGENT_ADMIN_COOKIE)?.value);
  if (!session) {
    redirect("/login");
  }

  const resolved = await resolveUserWorkspace(session);
  if (!resolved.ok) {
    return (
      <Shell>
        <AdsDenied text={`Нет доступа к разделу «${title}».`} href="/?hub=1" link="На главную" />
      </Shell>
    );
  }

  const isMaydiTeam = resolved.isPlatformAdmin || resolved.workspaceId === DEFAULT_WORKSPACE_ID;
  if (!isMaydiTeam) {
    return (
      <Shell>
        <AdsDenied text={`Раздел «${title}» доступен только команде платформы.`} href="/?hub=1" link="На главную" />
      </Shell>
    );
  }

  const isAdmin = canConfigureConsole(resolved);
  const adminOnly = LINKS.some((link) => link.href === href && link.adminOnly);
  if (resolved.role === "viewer" || (adminOnly && !isAdmin)) {
    return (
      <Shell>
        <AdsDenied
          text={`Раздел «${title}» открыт ${adminOnly ? "только администратору" : "администратору и менеджеру"}.`}
          href="/sales"
          link="В отдел продаж"
        />
      </Shell>
    );
  }

  const access = await getWorkspaceProductAccess(resolved.workspaceId);
  if (!access.sales.enabled && !isAdmin) {
    return (
      <Shell>
        <AdsDenied text="Отдел продаж не подключён." href="/?hub=1" link="На главную" />
      </Shell>
    );
  }

  return (
    <Shell>
      <SuperadminHeader active={href} isPlatformAdmin={resolved.isPlatformAdmin} />
      <main className="mcat-wrap mads-main">
        <div className="mads-title">
          <div>
            <h1>{title}</h1>
            <p>{sub}</p>
          </div>
        </div>
        <nav className="mcat-tabs mstool-subnav print:hidden" aria-label="Для продажи">
          {LINKS.filter((link) => isAdmin || !link.adminOnly).map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="mcat-tab"
              aria-current={link.href === href ? "page" : undefined}
            >
              {link.label}
            </Link>
          ))}
        </nav>
        {children}
      </main>
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className={`mcat mads mstool ${medeo.variable}`}>{children}</div>;
}
