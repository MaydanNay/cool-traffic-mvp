import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { PublicMessage } from "@/components/public/PublicShell";
import PublicClientProfileForm from "@/components/PublicClientProfileForm";
import { getPublicClientProfileByToken } from "@/lib/client-profile";
import { buildOgMetadata } from "@/lib/og-metadata";

export const dynamic = "force-dynamic";

/** Для анкеты на телефоне разрешаем масштабирование. */
export const viewport: Viewport = {
  maximumScale: 5,
  userScalable: true,
  themeColor: "#efece8",
};

export async function generateMetadata(): Promise<Metadata> {
  const og = buildOgMetadata({
    headers: await headers(),
    title: "Анкета подключения",
    description: "Заполните данные компании для настройки сервисов",
    robots: { index: false, follow: false },
  });
  return {
    ...og,
    referrer: "no-referrer",
  };
}

export default async function PublicClientOnboardingPage(context: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await context.params;
  const res = await getPublicClientProfileByToken(token);

  if (!res.ok) {
    return (
      <PublicMessage
        title="Ссылка недействительна"
        text="Срок её действия истёк, она была отозвана или введена с ошибкой. Запросите новую ссылку у вашей команды внедрения."
      />
    );
  }

  return <PublicClientProfileForm token={token} initial={res.data} />;
}
