import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { PublicMessage } from "@/components/public/PublicShell";
import PublicReviewClient from "@/components/PublicReviewClient";
import { buildOgMetadata } from "@/lib/og-metadata";
import { getPublicReviewByToken } from "@/lib/reputation-service";

export const dynamic = "force-dynamic";

/** В общей раскладке масштаб закрыт, а клиенту он может понадобиться. */
export const viewport: Viewport = { maximumScale: 5, userScalable: true, themeColor: "#efece8" };

export async function generateMetadata(): Promise<Metadata> {
  return buildOgMetadata({
    headers: await headers(),
    title: "Оценка визита",
    description: "Поделитесь впечатлением о визите",
    robots: { index: false, follow: false },
  });
}

export default async function PublicReviewPage(context: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await context.params;
  const res = await getPublicReviewByToken(token);

  if (!res.ok) {
    return <PublicMessage title="Ссылка не найдена" text="Она устарела или введена с ошибкой." />;
  }

  return <PublicReviewClient token={token} initial={res.review} />;
}
