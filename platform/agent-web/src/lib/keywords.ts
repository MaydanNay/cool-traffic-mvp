export type KeywordMatchMode = "contains" | "exact";

export type AgentKeywordDTO = {
  id: string;
  enabled: boolean;
  keyword: string;
  matchMode: KeywordMatchMode;
  message: string;
  link: string;
  hasFile: boolean;
  fileName: string | null;
  fileMimeType: string | null;
  fileSize: number | null;
  sortOrder: number;
  updatedAt: string;
};

export const MAX_KEYWORDS = 50;
export const MAX_KEYWORD_CHARS = 120;
export const MAX_KEYWORD_MESSAGE_CHARS = 4000;
export const MAX_KEYWORD_LINK_CHARS = 2000;
export const MAX_KEYWORD_FILE_BYTES = 5 * 1024 * 1024;

export function normalizeMatchMode(value: unknown): KeywordMatchMode {
  return value === "exact" ? "exact" : "contains";
}

export function normalizeKeywordPhrase(value: string): string {
  return value.trim().replace(/\s+/g, " ").slice(0, MAX_KEYWORD_CHARS);
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function toKeywordDTO(row: {
  id: string;
  enabled: boolean;
  keyword: string;
  matchMode: string;
  message: string | null;
  link: string | null;
  fileName: string | null;
  fileMimeType: string | null;
  fileSize: number | null;
  /** Prisma Bytes may be Buffer or Uint8Array depending on client version. */
  fileData: Buffer | Uint8Array | null;
  sortOrder: number;
  updatedAt: Date;
}): AgentKeywordDTO {
  const hasFile = Boolean(row.fileData && row.fileData.length > 0 && row.fileName);
  return {
    id: row.id,
    enabled: row.enabled,
    keyword: row.keyword,
    matchMode: normalizeMatchMode(row.matchMode),
    message: row.message ?? "",
    link: row.link ?? "",
    hasFile,
    fileName: hasFile ? row.fileName : null,
    fileMimeType: hasFile ? row.fileMimeType : null,
    fileSize: hasFile ? row.fileSize : null,
    sortOrder: row.sortOrder,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type ParsedKeywordInput =
  | {
      ok: true;
      data: {
        enabled: boolean;
        keyword: string;
        matchMode: KeywordMatchMode;
        message: string | null;
        link: string | null;
        sortOrder?: number;
        clearFile?: boolean;
      };
    }
  | { ok: false; error: string };

export function parseKeywordInput(body: unknown): ParsedKeywordInput {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Некорректный JSON" };
  }
  const record = body as Record<string, unknown>;

  if (typeof record.enabled !== "boolean") {
    return { ok: false, error: "enabled должен быть boolean" };
  }
  if (typeof record.keyword !== "string") {
    return { ok: false, error: "keyword должен быть строкой" };
  }
  const keyword = normalizeKeywordPhrase(record.keyword);
  if (!keyword) {
    return { ok: false, error: "Укажите ключевое слово" };
  }

  const matchMode = normalizeMatchMode(record.matchMode);

  if (typeof record.message !== "string") {
    return { ok: false, error: "message должен быть строкой" };
  }
  const message = record.message.trim();
  if (message.length > MAX_KEYWORD_MESSAGE_CHARS) {
    return {
      ok: false,
      error: `Сообщение слишком длинное (макс. ${MAX_KEYWORD_MESSAGE_CHARS})`,
    };
  }

  if (typeof record.link !== "string") {
    return { ok: false, error: "link должен быть строкой" };
  }
  const link = record.link.trim();
  if (link.length > MAX_KEYWORD_LINK_CHARS) {
    return { ok: false, error: `Ссылка слишком длинная (макс. ${MAX_KEYWORD_LINK_CHARS})` };
  }
  if (link && !isValidHttpUrl(link)) {
    return { ok: false, error: "Ссылка должна начинаться с http:// или https://" };
  }

  let sortOrder: number | undefined;
  if (record.sortOrder !== undefined) {
    if (typeof record.sortOrder !== "number" || !Number.isFinite(record.sortOrder)) {
      return { ok: false, error: "sortOrder должен быть числом" };
    }
    sortOrder = Math.max(0, Math.min(10_000, Math.trunc(record.sortOrder)));
  }

  const clearFile = record.clearFile === true;

  return {
    ok: true,
    data: {
      enabled: record.enabled,
      keyword,
      matchMode,
      message: message || null,
      link: link || null,
      ...(sortOrder !== undefined ? { sortOrder } : {}),
      ...(clearFile ? { clearFile: true } : {}),
    },
  };
}
