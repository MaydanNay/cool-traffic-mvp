/** Manual / file-import lead contacts for CRM admin. */

export const MANUAL_LEAD_SOURCE = "Ручной ввод";
export const IMPORT_LEAD_SOURCE = "Импорт файла";
export const MAX_IMPORT_ROWS = 500;
export const MAX_IMPORT_BYTES = 1 * 1024 * 1024;

export type ManualLeadInput = {
  name: string;
  phone: string | null;
  email: string | null;
  username: string | null;
};

export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/[^\d+]/g, "");
  if (!digits) return null;
  if (digits.startsWith("+")) {
    const rest = digits.slice(1).replace(/\D/g, "");
    return rest.length >= 8 ? `+${rest}` : null;
  }
  const only = digits.replace(/\D/g, "");
  return only.length >= 8 ? only : null;
}

export function normalizeUsername(raw: string | null | undefined): string | null {
  const v = raw?.trim().replace(/^@+/, "") || "";
  if (!v) return null;
  return v.slice(0, 120);
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = raw?.trim().toLowerCase() || "";
  if (!v) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return null;
  return v.slice(0, 180);
}

export function parseManualLeadInput(
  raw: Record<string, unknown>
): { ok: true; data: ManualLeadInput } | { ok: false; error: string } {
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return { ok: false, error: "Укажите имя" };
  if (name.length > 180) return { ok: false, error: "Имя слишком длинное" };

  const phone = normalizePhone(
    typeof raw.phone === "string" ? raw.phone : null
  );
  const email = normalizeEmail(
    typeof raw.email === "string" ? raw.email : null
  );
  const username = normalizeUsername(
    typeof raw.username === "string" ? raw.username : null
  );

  if (!phone && !email && !username) {
    return {
      ok: false,
      error: "Нужен хотя бы один контакт: телефон, email или username",
    };
  }

  if (typeof raw.phone === "string" && raw.phone.trim() && !phone) {
    return { ok: false, error: "Некорректный телефон" };
  }
  if (typeof raw.email === "string" && raw.email.trim() && !email) {
    return { ok: false, error: "Некорректный email" };
  }

  return {
    ok: true,
    data: { name: name.slice(0, 180), phone, email, username },
  };
}

function detectDelimiter(headerLine: string): "," | ";" | "\t" {
  const counts = {
    ",": (headerLine.match(/,/g) || []).length,
    ";": (headerLine.match(/;/g) || []).length,
    "\t": (headerLine.match(/\t/g) || []).length,
  };
  const best = (Object.entries(counts) as Array<["," | ";" | "\t", number]>).sort(
    (a, b) => b[1] - a[1]
  )[0];
  return best && best[1] > 0 ? best[0] : ",";
}

function splitCsvLine(line: string, delimiter: "," | ";" | "\t"): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function mapHeader(cell: string): keyof ManualLeadInput | null {
  const k = cell.trim().toLowerCase().replace(/^\ufeff/, "");
  if (["name", "имя", "фио", "client", "клиент"].includes(k)) return "name";
  if (["phone", "телефон", "тел", "mobile", "whatsapp", "wa"].includes(k)) {
    return "phone";
  }
  if (["email", "почта", "e-mail", "mail"].includes(k)) return "email";
  if (["username", "user", "ник", "instagram", "ig", "tg", "telegram"].includes(k)) {
    return "username";
  }
  return null;
}

/**
 * Parse CSV/TSV/semicolon text into lead rows.
 * Supports header row (name,phone,email,username) or positional columns.
 */
export function parseLeadsFileText(text: string): {
  rows: ManualLeadInput[];
  errors: Array<{ line: number; error: string }>;
} {
  const cleaned = text.replace(/^\ufeff/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = cleaned
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (!lines.length) {
    return { rows: [], errors: [{ line: 0, error: "Файл пустой" }] };
  }

  const delimiter = detectDelimiter(lines[0]);
  const firstCells = splitCsvLine(lines[0], delimiter);
  const headerMap = firstCells.map(mapHeader);
  const hasHeader = headerMap.some((h) => h !== null);

  let start = 0;
  let columns: Array<keyof ManualLeadInput | null> = ["name", "phone", "email", "username"];
  if (hasHeader) {
    columns = headerMap;
    start = 1;
  }

  const rows: ManualLeadInput[] = [];
  const errors: Array<{ line: number; error: string }> = [];

  for (let i = start; i < lines.length; i++) {
    if (rows.length >= MAX_IMPORT_ROWS) {
      errors.push({
        line: i + 1,
        error: `Достигнут лимит ${MAX_IMPORT_ROWS} строк`,
      });
      break;
    }
    const cells = splitCsvLine(lines[i], delimiter);
    const raw: Record<string, unknown> = {};
    columns.forEach((key, idx) => {
      if (!key) return;
      raw[key] = cells[idx] ?? "";
    });
    // Positional fallback when no header and only 1–2 columns
    if (!hasHeader && cells.length === 1) {
      raw.name = cells[0];
    } else if (!hasHeader && cells.length === 2 && !raw.phone) {
      raw.name = cells[0];
      raw.phone = cells[1];
    }

    const parsed = parseManualLeadInput(raw);
    if (!parsed.ok) {
      errors.push({ line: i + 1, error: parsed.error });
      continue;
    }
    rows.push(parsed.data);
  }

  return { rows, errors };
}
