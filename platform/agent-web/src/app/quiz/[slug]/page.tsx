import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import PublicQuizClient from "@/components/PublicQuizClient";
import { resolveBrandForHost } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import { getQuizBySlug } from "@/lib/quiz-store";
import { DEFAULT_WORKSPACE_ID, normalizeWorkspaceId } from "@/lib/workspace-modules";

export const dynamic = "force-dynamic";

/** В общей раскладке масштаб закрыт, а клиенту он может понадобиться. */
export const viewport: Viewport = { maximumScale: 5, userScalable: true, themeColor: "#efece8" };

function resolveWs(raw: string | string[] | undefined): string {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val || !val.trim()) return DEFAULT_WORKSPACE_ID;
  try {
    return normalizeWorkspaceId(val);
  } catch {
    return DEFAULT_WORKSPACE_ID;
  }
}

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ws?: string | string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = resolveWs(sp.ws);
  const quiz = await getQuizBySlug(slug, ws);
  const h = await headers();
  const brandName = resolveBrandForHost(h.get("x-forwarded-host") || h.get("host")).name;
  if (!quiz) {
    return buildOgMetadata({
      headers: h,
      title: `Квиз не найден · ${brandName}`,
      pathname: `/quiz/${slug}`,
    });
  }
  return buildOgMetadata({
    headers: h,
    title: `${quiz.title} · ${brandName}`,
    description: quiz.subheadline,
    pathname: `/quiz/${slug}`,
  });
}

export default async function PublicQuizPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ ws?: string | string[] }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = resolveWs(sp.ws);
  const quiz = await getQuizBySlug(slug, ws);
  if (!quiz) {
    notFound();
  }

  return <PublicQuizClient quiz={quiz} workspaceId={ws} />;
}
