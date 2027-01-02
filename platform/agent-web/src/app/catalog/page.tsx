import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import ServiceCatalogPanel from "@/components/ServiceCatalogPanel";
import { getClientBrand } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import {
  AGENT_ADMIN_COOKIE,
  getConfiguredAdminEmail,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import { prisma } from "@/lib/prisma";
import { SERVICE_CATALOG } from "@/lib/service-catalog";
import {
  DEFAULT_WORKSPACE_ID,
  KNOWN_WORKSPACE_MODULES,
  isWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return buildOgMetadata({
    headers: await headers(),
    title: "maydi — Каталог решений",
    description: "Готовые AI-сервисы для продаж, рекламы и управления командой. Запуск за 1–3 дня.",
    pathname: "/catalog",
  });
}

export default async function CatalogPage({
  searchParams,
}: {
  searchParams: Promise<{ pick?: string }>;
}) {
  if (getClientBrand()) notFound(); // каталог maydi, на сервере клиента не нужен
  const params = await searchParams;
  const validIds = new Set(SERVICE_CATALOG.map((item) => item.id));
  const initialSelectedIds = Array.from(
    new Set(
      (params.pick || "")
        .split(",")
        .map((id) => id.trim())
        .filter((id) => validIds.has(id))
    )
  );
  const cookieStore = await cookies();
  const session = verifyPasswordSessionToken(
    cookieStore.get(AGENT_ADMIN_COOKIE)?.value
  );

  let authenticated = false;
  let workspaceId = DEFAULT_WORKSPACE_ID;
  const enabledModules: string[] = [];

  if (session) {
    const email = session.email.toLowerCase();
    try {
      const member = await prisma.tenantUser.findFirst({
        where: { email, active: true },
        select: { workspaceId: true },
      });
      if (member) {
        authenticated = true;
        workspaceId = member.workspaceId;
      } else if (email === getConfiguredAdminEmail()) {
        authenticated = true;
      }
    } catch {
      authenticated = true;
    }

    if (authenticated) {
      const states = await Promise.all(
        KNOWN_WORKSPACE_MODULES.map(async (m) => ({
          key: m,
          enabled: await isWorkspaceModuleEnabled(workspaceId, m, { fallback: false }),
        }))
      );
      for (const s of states) {
        if (s.enabled) enabledModules.push(s.key);
      }
    }
  }

  return (
    <ServiceCatalogPanel
      authenticated={authenticated}
      enabledModules={enabledModules}
      initialSelectedIds={initialSelectedIds}
    />
  );
}
