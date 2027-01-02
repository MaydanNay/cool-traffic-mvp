import { lookup } from "node:dns/promises";
import https from "node:https";
import zlib from "node:zlib";
import { isIP, type LookupFunction } from "node:net";

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  return false;
}

function mappedIpv4(normalized: string): string | null {
  const dotted = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex) return null;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

function isPrivateIp(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) {
    const normalized = ip.toLowerCase().split("%")[0];
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(normalized)) return true;
    if (normalized.startsWith("ff")) return true;
    if (normalized.startsWith("fec") || normalized.startsWith("fed") || normalized.startsWith("fee") || normalized.startsWith("fef")) {
      return true;
    }
    const mapped = mappedIpv4(normalized);
    if (mapped) return isPrivateIpv4(mapped);
    if (normalized.startsWith("64:ff9b:")) return true;
    return false;
  }
  return true;
}

function hostnameBlocked(host: string): boolean {
  return (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}

function parsePublicHttps(raw: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (hostnameBlocked(host)) return null;
  return parsed;
}

async function resolvePublicAddresses(host: string): Promise<{ address: string; family: number }[] | null> {
  if (isIP(host)) {
    return isPrivateIp(host) ? null : [{ address: host, family: isIP(host) }];
  }
  try {
    const addresses = await lookup(host, { all: true, verbatim: true });
    if (addresses.length === 0) return null;
    if (addresses.some((entry) => isPrivateIp(entry.address))) return null;
    return addresses.map((entry) => ({ address: entry.address, family: entry.family }));
  } catch {
    return null;
  }
}

/** True when an HTTPS URL resolves only to public addresses. */
export async function isPublicHttpsUrl(raw: string): Promise<boolean> {
  const parsed = parsePublicHttps(raw);
  if (!parsed) return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (await resolvePublicAddresses(host)) !== null;
}

type PinnedResponse = {
  status: number;
  headers: Headers;
  body: Buffer;
};

function requestPinned(
  url: URL,
  addresses: { address: string; family: number }[],
  headers: Headers,
  signal: AbortSignal | null | undefined,
  maxBytes: number
): Promise<PinnedResponse | null> {
  return new Promise((resolve) => {
    const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
      if (options && typeof options === "object" && options.all) {
        callback(null, addresses);
        return;
      }
      callback(null, addresses[0].address, addresses[0].family);
    };

    const requestHeaders: Record<string, string> = { "accept-encoding": "gzip, deflate, br" };
    headers.forEach((value, key) => {
      if (key.toLowerCase() === "accept-encoding" || key.toLowerCase() === "host") return;
      requestHeaders[key] = value;
    });

    const req = https.request(
      url,
      {
        method: "GET",
        headers: requestHeaders,
        lookup: pinnedLookup,
        signal: signal ?? undefined,
        servername: isIP(url.hostname.replace(/^\[|\]$/g, "")) ? undefined : url.hostname,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const declared = Number(res.headers["content-length"] || 0);
        if (declared > maxBytes) {
          res.destroy();
          resolve(null);
          return;
        }
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            resolve(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            if (key === "content-encoding" || key === "content-length") continue;
            responseHeaders.set(key, Array.isArray(value) ? value.join(", ") : value);
          }
          let body = Buffer.concat(chunks);
          const encoding = String(res.headers["content-encoding"] || "").toLowerCase();
          try {
            if (encoding === "gzip") body = zlib.gunzipSync(body, { maxOutputLength: maxBytes });
            else if (encoding === "deflate") body = zlib.inflateSync(body, { maxOutputLength: maxBytes });
            else if (encoding === "br") body = zlib.brotliDecompressSync(body, { maxOutputLength: maxBytes });
            else if (encoding && encoding !== "identity") {
              resolve(null);
              return;
            }
          } catch {
            resolve(null);
            return;
          }
          if (body.length > maxBytes) {
            resolve(null);
            return;
          }
          resolve({
            status: res.statusCode || 0,
            headers: responseHeaders,
            body,
          });
        });
        res.on("error", () => resolve(null));
      }
    );
    req.on("error", () => resolve(null));
    req.end();
  });
}

/**
 * Fetch an HTTPS resource without following redirects to unchecked hosts.
 * The connection uses the addresses that were checked, so a later DNS answer
 * cannot point the request at a private address.
 * Each redirect target is checked again before it is requested.
 */
export async function fetchPublicHttps(
  raw: string,
  init: RequestInit & { maxRedirects?: number; maxBytes?: number } = {}
): Promise<Response | null> {
  const { maxRedirects = 3, maxBytes = DEFAULT_MAX_BYTES, ...requestInit } = init;
  if (requestInit.method && requestInit.method.toUpperCase() !== "GET") return null;

  let current = raw;
  let headers = new Headers(requestInit.headers);
  let previousHost = "";
  try {
    previousHost = new URL(raw).host;
  } catch {
    return null;
  }

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = parsePublicHttps(current);
    if (!parsed) return null;
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const addresses = await resolvePublicAddresses(host);
    if (!addresses) return null;

    let response: PinnedResponse | null;
    try {
      response = await requestPinned(parsed, addresses, headers, requestInit.signal, maxBytes);
    } catch {
      return null;
    }
    if (!response) return null;

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return null;
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return null;
      }
      current = next.toString();
      // Do not forward credentials to a different host after a redirect.
      if (next.host !== previousHost) {
        headers = new Headers(headers);
        headers.delete("authorization");
        headers.delete("cookie");
      }
      previousHost = next.host;
      continue;
    }

    if (response.status < 200 || response.status > 599) return null;
    const noBody = response.status === 204 || response.status === 205 || response.status === 304;
    try {
      return new Response(noBody ? null : new Uint8Array(response.body), {
        status: response.status,
        headers: response.headers,
      });
    } catch {
      return null;
    }
  }
  return null;
}
