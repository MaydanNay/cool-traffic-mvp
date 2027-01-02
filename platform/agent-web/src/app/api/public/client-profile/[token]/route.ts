import { NextResponse } from "next/server";
import {
  checkPublicClientProfileRateLimit,
  getPublicClientProfileByToken,
  submitPublicClientProfileByToken,
} from "@/lib/client-profile";

const MAX_PUBLIC_JSON_BYTES = 16 * 1024;
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function jsonResponse(body: unknown, status = 200, extra?: Record<string, string>) {
  return NextResponse.json(body, {
    status,
    headers: { ...SECURITY_HEADERS, ...extra },
  });
}

function clientKey(request: Request, token: string): string {
  const ip =
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  return `${ip.slice(0, 64)}:${token.slice(0, 16)}`;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params;
  const rl = checkPublicClientProfileRateLimit(clientKey(request, token));
  if (!rl.allowed) {
    return jsonResponse(
      { error: "Слишком много запросов. Повторите позже." },
      429,
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  const res = await getPublicClientProfileByToken(token);
  if (!res.ok) {
    return jsonResponse({ error: res.error }, res.status);
  }
  return jsonResponse({ ok: true, ...res.data });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> }
) {
  const { token } = await context.params;
  const rl = checkPublicClientProfileRateLimit(clientKey(request, token));
  if (!rl.allowed) {
    return jsonResponse(
      { error: "Слишком много запросов. Повторите позже." },
      429,
      { "Retry-After": String(rl.retryAfterSec) }
    );
  }

  const rawText = await request.text().catch(() => "");
  if (Buffer.byteLength(rawText, "utf8") > MAX_PUBLIC_JSON_BYTES) {
    return jsonResponse({ error: "Слишком большой размер запроса" }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Ожидается JSON-объект" }, 400);
  }

  const res = await submitPublicClientProfileByToken(token, body);
  if (!res.ok) {
    return jsonResponse(
      { error: res.error, errors: "errors" in res ? res.errors : undefined },
      res.status
    );
  }
  return jsonResponse({ ok: true, ...res.data });
}
