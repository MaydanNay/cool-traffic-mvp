/**
 * Обёртка над fetch для Meta Graph API с ретраями (429 / 5xx / сетевые сбои),
 * экспоненциальным backoff и поддержкой заголовка Retry-After.
 */

export type MetaGraphFetchOptions = RequestInit & {
  /** Максимальное количество попыток (по умолчанию 3). */
  maxAttempts?: number;
  /** Базовая задержка перед повтором в мс (по умолчанию 500). */
  backoffBaseMs?: number;
  /** Таймаут одного запроса в мс (по умолчанию 20_000). */
  timeoutMs?: number;
  /** Инъекция функции задержки для тестов. */
  sleepFn?: (ms: number) => Promise<void>;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const MAX_RETRY_AFTER_MS = 30_000;

export function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
  }

  const targetTs = Date.parse(trimmed);
  if (Number.isFinite(targetTs)) {
    const diff = targetTs - Date.now();
    if (diff > 0) {
      return Math.min(diff, MAX_RETRY_AFTER_MS);
    }
    return 0;
  }

  return null;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function fetchMetaGraph(
  url: string,
  options: MetaGraphFetchOptions = {}
): Promise<Response> {
  const {
    maxAttempts = 3,
    backoffBaseMs = 500,
    timeoutMs = 20_000,
    sleepFn = defaultSleep,
    signal: externalSignal,
    ...fetchInit
  } = options;

  const attempts = Math.max(1, maxAttempts);
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (externalSignal?.aborted) {
      throw externalSignal.reason ?? new DOMException("Aborted", "AbortError");
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = externalSignal
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;

    try {
      const res = await fetch(url, {
        ...fetchInit,
        signal: combinedSignal,
      });

      if (!isRetryableStatus(res.status) || attempt === attempts) {
        return res;
      }

      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      await res.body?.cancel().catch(() => {});
      const expBackoff = backoffBaseMs * 2 ** (attempt - 1);
      const jitter = Math.floor(Math.random() * 150);
      const delayMs = retryAfterMs !== null ? retryAfterMs : expBackoff + jitter;

      await sleepFn(delayMs);
    } catch (error) {
      lastError = error;
      if (externalSignal?.aborted || attempt === attempts) {
        throw error;
      }
      const expBackoff = backoffBaseMs * 2 ** (attempt - 1);
      const jitter = Math.floor(Math.random() * 150);
      await sleepFn(expBackoff + jitter);
    }
  }

  throw lastError ?? new Error("fetchMetaGraph: исчерпаны попытки");
}
