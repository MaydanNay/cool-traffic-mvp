import { NextResponse, type NextRequest } from "next/server";

/** Документы составлены от имени AI Pro School: на сервере клиента их не показываем. */
const LEGAL_PATH = /^\/(privacy|terms|data[-_]deletion)(\.html)?\/?$/;

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function originOf(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function allowedOrigins(request: NextRequest): Set<string> {
  const origins = new Set<string>();
  origins.add(request.nextUrl.origin);

  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(":", "");
  if (host) {
    const forwarded = originOf(`${proto}://${host.split(",")[0].trim()}`);
    if (forwarded) origins.add(forwarded);
  }

  for (const configured of [process.env.AGENT_PUBLIC_URL, process.env.AGENT_WEB_PUBLIC_URL]) {
    const origin = originOf(configured?.trim() || null);
    if (origin) origins.add(origin);
  }
  return origins;
}

/**
 * The admin cookie uses SameSite=None in production for the Telegram WebView,
 * so browsers send it on cross-site requests. Reject state-changing admin
 * requests that come from another origin.
 */
export function proxy(request: NextRequest) {
  if (LEGAL_PATH.test(request.nextUrl.pathname)) {
    if (!(process.env.CLIENT_BRAND_NAME || "").trim()) return NextResponse.next();
    return new NextResponse("Страница не найдена", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  if (SAFE_METHODS.has(request.method)) return NextResponse.next();

  const originHeader = request.headers.get("origin");
  const source = originHeader ?? originOf(request.headers.get("referer"));
  if (source === null && !originHeader) return NextResponse.next();

  if (source === "null" || !source || !allowedOrigins(request).has(source)) {
    return NextResponse.json({ error: "Запрос с другого сайта отклонён" }, { status: 403 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/admin/:path*",
    "/api/crm/:path*",
    "/api/analytics/:path*",
    "/api/ads/:path*",
    "/api/audio/:path*",
    "/privacy",
    "/terms",
    "/data-deletion",
    "/data_deletion",
    "/data_deletion.html",
  ],
};
