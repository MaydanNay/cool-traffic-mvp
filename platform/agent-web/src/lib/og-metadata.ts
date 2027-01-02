import type { Metadata } from "next";
import { resolveBrandForHost, type BrandConfig } from "@/lib/brand";

type HeadersLike = {
  get(name: string): string | null;
};

const VALID_HOST_RE = /^[a-z0-9.-]+(:\d{1,5})?$/i;

function isLocalHost(host: string): boolean {
  const hostname = host.split(":")[0]?.toLowerCase() ?? "";
  return hostname === "localhost" || hostname === "127.0.0.1";
}

function isAllowedPublicHost(rawHost: string): boolean {
  const hostname = rawHost.split(":")[0]?.toLowerCase() ?? "";
  if (!hostname) return false;
  if (hostname === "localhost" || hostname === "127.0.0.1") return true;
  if (hostname === "maydi.net" || hostname.endsWith(".maydi.net")) return true;
  if (hostname === "ai-pro-school.kz" || hostname.endsWith(".ai-pro-school.kz")) return true;

  const fallback = (process.env.AGENT_PUBLIC_URL || "").trim();
  if (fallback) {
    try {
      const envHost = new URL(fallback).hostname.toLowerCase();
      if (envHost && hostname === envHost) return true;
    } catch {
      // игнорируем некорректный env
    }
  }

  const extra = (process.env.ALLOWED_OG_HOSTS || "").trim();
  if (extra) {
    for (const part of extra.split(",")) {
      const allowed = part.trim().split(":")[0]?.toLowerCase();
      if (allowed && hostname === allowed) return true;
    }
  }

  return false;
}

function normalizeFallbackOrigin(): { origin: string; host: string } {
  const raw = (process.env.AGENT_PUBLIC_URL || "").trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return { origin: parsed.origin, host: parsed.host };
      }
    } catch {
      // игнорируем некорректный env
    }
  }
  return { origin: "https://maydi.net", host: "maydi.net" };
}

/**
 * Безопасно определяет origin и host текущего запроса (с защитой от Host Header Injection).
 */
export function resolveRequestOrigin(headersLike: HeadersLike): {
  origin: string;
  host: string;
} {
  const rawHost = (
    headersLike.get("x-forwarded-host") ||
    headersLike.get("host") ||
    ""
  )
    .split(",")[0]
    ?.trim();

  if (
    !rawHost ||
    !VALID_HOST_RE.test(rawHost) ||
    rawHost.includes("..") ||
    !isAllowedPublicHost(rawHost)
  ) {
    return normalizeFallbackOrigin();
  }

  const rawProto = (headersLike.get("x-forwarded-proto") || "")
    .split(",")[0]
    ?.trim()
    .toLowerCase();
  const proto =
    rawProto === "http" && isLocalHost(rawHost) ? "http" : "https";

  try {
    const url = new URL(`${proto}://${rawHost}`);
    return { origin: url.origin, host: url.host };
  } catch {
    return normalizeFallbackOrigin();
  }
}

/**
 * Возвращает путь к OG-обложке, alt-текст и siteName в зависимости от бренда домена.
 */
export function resolveOgImageForHost(host: string | null | undefined): {
  /** null: у клиента своей обложки нет, чужую не показываем */
  path: string | null;
  alt: string;
  siteName: string;
  defaultDescription: string;
} {
  const brand = resolveBrandForHost(host);
  if (brand.key === "client") {
    return { path: null, alt: brand.name, siteName: brand.name, defaultDescription: brand.pageTitle };
  }
  if (brand.key === "aipro") {
    return {
      path: "/og-aipro.png",
      alt: "AI Pro School — Отдел продаж и CRM",
      siteName: "AI Pro School",
      defaultDescription: "AI-отдел продаж, CRM и аналитика диалогов AI Pro School",
    };
  }
  if (brand.monochrome) {
    return {
      path: "/og-target.png",
      alt: "maydi Target — Управление рекламой и Meta CAPI",
      siteName: "maydi Target",
      defaultDescription: "РНП, алерты, сквозная аналитика в тенге и база связок Meta Ads",
    };
  }
  return {
    path: "/og-cover.png",
    alt: "maydi — Платформа AI-автоматизации продаж и маркетинга",
    siteName: "maydi",
    defaultDescription: "Платформа AI-автоматизации продаж, рекламы и управления командой maydi",
  };
}

/**
 * Фавикон по бренду домена. Знак «.md» показывается только на доменах maydi,
 * у AI Pro School остаётся прежняя иконка. Значки maydi лежат под своими именами:
 * стандартные пути (/favicon.ico, /apple-touch-icon.png) браузер запрашивает сам.
 */
function resolveIconsForBrand(brand: BrandConfig): Metadata["icons"] {
  if (brand.key === "client") {
    const [fill, ink] = brand.accent === "blue" ? ["#2f6bea", "#ffffff"] : ["#ffb886", "#22150b"];
    const letter = brand.shortMark.replace(/[<>&"']/g, "");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="${fill}"/><text x="32" y="45" font-family="system-ui,sans-serif" font-size="38" font-weight="700" text-anchor="middle" fill="${ink}">${letter}</text></svg>`;
    return { icon: { url: `data:image/svg+xml,${encodeURIComponent(svg)}`, type: "image/svg+xml" } };
  }
  if (brand.key === "aipro") return { icon: "/favicon.ico" };
  return {
    icon: [
      { url: "/favicon-maydi.ico?v=2", sizes: "48x48" },
      { url: "/icon-maydi.svg?v=2", type: "image/svg+xml" },
    ],
    apple: "/apple-touch-icon-maydi.png",
  };
}

/**
 * Собирает полные Open Graph и Twitter Card метаданные с абсолютным URL обложки 1200×630.
 */
export function buildOgMetadata(params: {
  headers: HeadersLike;
  title?: string;
  description?: string;
  pathname?: string;
  robots?: Metadata["robots"];
}): Metadata {
  const { origin, host } = resolveRequestOrigin(params.headers);
  const brand = resolveBrandForHost(host);
  const img = resolveOgImageForHost(host);

  const title = params.title || brand.pageTitle;
  const description = params.description || img.defaultDescription;
  const imageUrl = img.path ? `${origin}${img.path}` : null;
  const cleanPath =
    params.pathname && params.pathname.startsWith("/") ? params.pathname : "";
  const pageUrl = cleanPath ? `${origin}${cleanPath}` : origin;

  return {
    metadataBase: new URL(origin),
    title,
    description,
    icons: resolveIconsForBrand(brand),
    openGraph: {
      type: "website",
      locale: "ru_RU",
      siteName: img.siteName,
      title,
      description,
      url: pageUrl,
      images: imageUrl ? [{ url: imageUrl, width: 1200, height: 630, alt: img.alt, type: "image/png" }] : [],
    },
    twitter: {
      card: imageUrl ? "summary_large_image" : "summary",
      title,
      description,
      images: imageUrl ? [imageUrl] : [],
    },
    ...(params.robots ? { robots: params.robots } : {}),
  };
}
