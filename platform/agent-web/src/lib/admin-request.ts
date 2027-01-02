export const NO_CONNECTION = "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";

/** Запрос к API админки: ошибки всегда на русском. login: без входа отправить на страницу входа. */
export async function adminRequest<T = Record<string, unknown>>(
  url: string,
  { json, login, ...init }: RequestInit & { json?: unknown; login?: boolean } = {}
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      ...init,
      ...(json === undefined
        ? {}
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) }),
    });
  } catch {
    throw new Error(NO_CONNECTION);
  }
  if (login && res.status === 401) {
    window.location.assign("/login");
  }
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error || `Ошибка сервера (${res.status})`);
  return data;
}

export const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Что-то пошло не так. Попробуйте ещё раз.";
