import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import AdminLoginForm from "@/components/AdminLoginForm";
import { isAnyAdminAuthConfigured } from "@/lib/admin-auth";
import { resolveBrandForHost } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import { AGENT_ADMIN_COOKIE, verifyPasswordSessionToken } from "@/lib/password-auth";
import { medeo } from "@/app/catalog/font";
import "@/app/catalog/catalog.css";
import "@/app/ads/ads.css";
import "@/app/hub.css";

export const dynamic = "force-dynamic";

const shell = `mcat mads ${medeo.variable}`;

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return buildOgMetadata({
    headers: h,
    title: brand.pageTitle,
    pathname: "/login",
  });
}

export default async function LoginPage() {
  if (!isAnyAdminAuthConfigured()) {
    return (
      <div className={shell}>
        <div className="mhub-center">
          <div className="mhub-message">
            <h1>Вход не настроен</h1>
            <p>Задайте email и пароль и/или список Telegram-администраторов в .env</p>
          </div>
        </div>
      </div>
    );
  }

  const cookieStore = await cookies();
  const session = verifyPasswordSessionToken(cookieStore.get(AGENT_ADMIN_COOKIE)?.value);
  if (session) {
    redirect("/");
  }

  const h = await headers();
  const brand = resolveBrandForHost(h.get("host"));
  return (
    <div className={shell}>
      <AdminLoginForm brand={brand} />
    </div>
  );
}
