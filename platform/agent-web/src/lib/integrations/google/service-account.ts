import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type GoogleServiceAccountCreds = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

type CachedToken = {
  accessToken: string;
  expiresAtMs: number;
};

const tokenCache = new Map<string, CachedToken>();
const inFlightTokens = new Map<string, Promise<string>>();

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function parseCredsObject(raw: unknown): GoogleServiceAccountCreds | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return null;
  }
  const rec = obj as Record<string, unknown>;
  const clientEmail = typeof rec.client_email === "string" ? rec.client_email.trim() : "";
  const privateKey = typeof rec.private_key === "string" ? rec.private_key.trim() : "";
  const tokenUri = typeof rec.token_uri === "string" ? rec.token_uri.trim() : undefined;
  if (!clientEmail || !privateKey) {
    return null;
  }
  return { client_email: clientEmail, private_key: privateKey, token_uri: tokenUri };
}

/**
 * Ищет общие учётные данные Google Service Account:
 * 1) config.serviceAccountJson (per-tenant)
 * 2) GOOGLE_SERVICE_ACCOUNT_JSON (env)
 * 3) GOOGLE_SERVICE_ACCOUNT_FILE (env)
 * 4) Общий файл cool-traffic-mvp/secrets/service_account.json
 */
export function resolveGoogleServiceAccountCreds(
  tenantConfig?: Record<string, unknown> | null
): GoogleServiceAccountCreds | null {
  if (tenantConfig?.serviceAccountJson) {
    const fromTenant = parseCredsObject(tenantConfig.serviceAccountJson);
    if (fromTenant) return fromTenant;
  }

  const envJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (envJson) {
    const fromEnv = parseCredsObject(envJson);
    if (fromEnv) return fromEnv;
  }

  const candidatePaths: string[] = [];
  if (process.env.GOOGLE_SERVICE_ACCOUNT_FILE?.trim()) {
    candidatePaths.push(process.env.GOOGLE_SERVICE_ACCOUNT_FILE.trim());
  }
  const cwd = process.cwd();
  candidatePaths.push(
    path.resolve(cwd, "secrets/service_account.json"),
    path.resolve(cwd, "../cool-traffic-mvp/secrets/service_account.json"),
    path.resolve(cwd, "cool-traffic-mvp/secrets/service_account.json")
  );

  for (const p of candidatePaths) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        const content = fs.readFileSync(p, "utf8");
        const parsed = parseCredsObject(content);
        if (parsed) return parsed;
      }
    } catch {
      // Игнорируем недоступный путь и пробуем следующий
    }
  }

  return null;
}

/**
 * Получает OAuth2 Bearer access_token для Google API по Service Account (RS256 JWT)
 * с кэшированием в памяти до истечения срока действия.
 */
export async function getGoogleServiceAccountAccessToken(
  creds: GoogleServiceAccountCreds,
  scope = "https://www.googleapis.com/auth/calendar"
): Promise<string> {
  const cacheKey = `${creds.client_email}::${scope}`;
  const nowMs = Date.now();
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + 60_000) {
    return cached.accessToken;
  }

  const existing = inFlightTokens.get(cacheKey);
  if (existing) {
    return existing;
  }

  const tokenUri = creds.token_uri || "https://oauth2.googleapis.com/token";
  const promise = (async () => {
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + 3600;

    const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: creds.client_email,
        scope,
        aud: tokenUri,
        iat,
        exp,
      })
    );
    const signingInput = `${header}.${payload}`;
    const signature = crypto.sign("RSA-SHA256", Buffer.from(signingInput), creds.private_key);
    const jwt = `${signingInput}.${base64UrlEncode(signature)}`;

    const res = await fetch(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: jwt,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await res.json().catch(() => ({}))) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
      error_description?: string;
    };
    if (!res.ok || !data.access_token) {
      throw new Error(
        `Google Service Account OAuth HTTP ${res.status}: ${data.error_description || data.error || "no access_token"}`
      );
    }

    const ttlSec = typeof data.expires_in === "number" && data.expires_in > 120 ? data.expires_in : 3600;
    tokenCache.set(cacheKey, {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + (ttlSec - 120) * 1000,
    });
    return data.access_token;
  })().finally(() => {
    inFlightTokens.delete(cacheKey);
  });

  inFlightTokens.set(cacheKey, promise);
  return promise;
}

export function invalidateGoogleServiceAccountToken(
  creds: GoogleServiceAccountCreds,
  scope = "https://www.googleapis.com/auth/calendar"
): void {
  tokenCache.delete(`${creds.client_email}::${scope}`);
}

export function clearGoogleServiceAccountTokenCache(): void {
  tokenCache.clear();
  inFlightTokens.clear();
}
