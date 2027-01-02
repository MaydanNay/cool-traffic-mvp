/**
 * Серверный BFF-клиент для проксирования запросов из agent-web в cool-traffic-mvp
 * (чтобы не светить COOL_TRAFFIC_API_KEY в браузере).
 */

export type CoolTrafficProxyResult<T = unknown> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; data?: unknown };

export function getCoolTrafficServiceUrl(): string {
  const raw = (process.env.COOL_TRAFFIC_URL || "").trim().replace(/\/$/, "");
  return raw || "http://127.0.0.1:8000";
}

/** detail бывает строкой, а при неверных полях списком [{ loc, msg }]. */
function detailText(detail: unknown, status: number): string {
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return `HTTP ${status}`;
  const fields = detail.map((item) => (Array.isArray(item?.loc) ? item.loc.at(-1) : null)).filter(Boolean);
  return `Сервис рекламы не принял данные${fields.length ? `: ${fields.join(", ")}` : ""}`;
}

export async function callCoolTrafficApi<T = unknown>(
  path: string,
  init?: {
    method?: "GET" | "POST" | "PATCH";
    body?: unknown;
    timeoutMs?: number;
  }
): Promise<CoolTrafficProxyResult<T>> {
  const baseUrl = getCoolTrafficServiceUrl();
  const apiKey = (process.env.COOL_TRAFFIC_API_KEY || "").trim();
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers["X-API-Key"] = apiKey;
  }
  if (init?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: init?.method || "GET",
      headers,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init?.timeoutMs ?? 25_000),
      cache: "no-store",
    });

    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }

    if (!res.ok) {
      const detail =
        parsed && typeof parsed === "object" && "detail" in parsed
          ? detailText((parsed as { detail: unknown }).detail, res.status)
          : `HTTP ${res.status}`;
      return { ok: false, status: res.status, error: detail, data: parsed };
    }

    return { ok: true, status: res.status, data: parsed as T };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: `Сервис cool-traffic-mvp (${baseUrl}) недоступен: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
