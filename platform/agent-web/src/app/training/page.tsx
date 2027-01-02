import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import TrainingLandingPanel from "@/components/TrainingLandingPanel";
import { getClientBrand } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import {
  AGENT_ADMIN_COOKIE,
  getConfiguredAdminEmail,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";
import { prisma } from "@/lib/prisma";
import { medeo } from "../catalog/font";
import "../catalog/catalog.css";
import "./training.css";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return buildOgMetadata({
    headers: await headers(),
    title: "maydi — Офлайн-обучение Claude Code (300 000 ₸)",
    description:
      "Корпоративный офлайн-практикум по Claude Code для вашей команды: 2–3 часа на реальных задачах бизнеса за 300 000 ₸.",
    pathname: "/training",
  });
}

export default async function TrainingPage() {
  if (getClientBrand()) notFound(); // лендинг maydi, на сервере клиента не нужен

  const cookieStore = await cookies();
  const session = verifyPasswordSessionToken(
    cookieStore.get(AGENT_ADMIN_COOKIE)?.value
  );

  let authenticated = false;
  if (session) {
    const email = session.email.toLowerCase();
    try {
      const member = await prisma.tenantUser.findFirst({
        where: { email, active: true },
        select: { workspaceId: true },
      });
      if (member || email === getConfiguredAdminEmail()) {
        authenticated = true;
      }
    } catch {
      authenticated = true;
    }
  }

  return (
    <div className={`mcat ${medeo.variable}`}>
      <TrainingLandingPanel authenticated={authenticated} />
    </div>
  );
}
