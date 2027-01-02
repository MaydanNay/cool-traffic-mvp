/** Своя расшифровка (audio-service). Работает, только когда заданы и адрес, и ключ. */

/** Запись звонка на слабом сервере разбирается долго. */
const DEFAULT_TIMEOUT_MS = 150_000;

/**
 * Текст записи или null, если дальше идти прежним путём: не настроено, сервис недоступен,
 * не принял файл или не услышал речи. Язык определяет сам сервис. Не бросает исключений.
 */
export async function transcribeLocally(
  buffer: Buffer,
  filename: string,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const url = env.AUDIO_SERVICE_URL?.trim().replace(/\/+$/, "");
  const key = env.AUDIO_SERVICE_API_KEY?.trim();
  if (!url || !key) return null;

  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(buffer)]), filename);
  try {
    const res = await fetchImpl(`${url}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { "X-API-Key": key },
      body: form,
      signal: AbortSignal.timeout(Number(env.AUDIO_SERVICE_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn("[agent-web/transcribe] audio-service:", res.status);
      return null;
    }
    const data = (await res.json()) as { text?: unknown };
    return typeof data.text === "string" && data.text.trim() ? data.text.trim() : null;
  } catch (err) {
    console.warn("[agent-web/transcribe] audio-service unavailable:", err instanceof Error ? err.name : "error");
    return null;
  }
}
