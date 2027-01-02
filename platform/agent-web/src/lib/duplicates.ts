/**
 * Подсказки о возможных дублях. Только сравнение: ничего не объединяется и не удаляется.
 * Правило: разные БИН/ИИН означают разных контрагентов, как бы ни были похожи названия.
 */

export type Party = {
  id: string;
  /** Откуда запись: CRM или файл. */
  origin: "crm" | "file";
  name: string;
  phone?: string | null;
  bin?: string | null;
};

export type DuplicateReason = "bin" | "phone" | "name";

export type DuplicatePair = {
  a: Party;
  b: Party;
  reasons: DuplicateReason[];
  /** Похожесть названий, 0–100. */
  similarity: number;
};

export const NAME_THRESHOLD = 90;
export const MAX_PAIRS = 300;
/** Слишком частый ключ (телефон колл-центра, частое имя) пары не порождает. */
const MAX_BLOCK = 60;

const LEGAL_FORMS = new Set(["тоо", "ао", "оао", "зао", "ооо", "ип", "кх", "пк", "гу", "кгп", "жшс", "жк", "llp", "llc", "ltd"]);

export function normalizePhone(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits.length >= 7 ? digits : null;
}

export function normalizeBin(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length === 12 ? digits : null;
}

/** «Нұрлан» и «Нурлан» пишут про одного человека: казахские буквы сравниваются как близкие русские. */
const KAZAKH: Record<string, string> = { ә: "а", ғ: "г", қ: "к", ң: "н", ө: "о", ұ: "у", ү: "у", һ: "х", і: "и" };

/** Слова названия без правовой формы и знаков, по алфавиту. */
export function nameTokens(raw: string | null | undefined): string[] {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t && !LEGAL_FORMS.has(t))
    .map((t) => t.replace(/[әғқңөұүһі]/g, (c) => KAZAKH[c]!))
    .sort();
}

function ratio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 100;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return Math.round((1 - prev[b.length]! / Math.max(a.length, b.length)) * 100);
}

type Prepared = { party: Party; phone: string | null; bin: string | null; tokens: string[] };

function compare(x: Prepared, y: Prepared): DuplicatePair | null {
  if (x.bin && y.bin && x.bin !== y.bin) return null;
  const similarity = ratio(x.tokens.join(" ").slice(0, 120), y.tokens.join(" ").slice(0, 120));
  const reasons: DuplicateReason[] = [];
  if (x.bin && x.bin === y.bin) reasons.push("bin");
  if (x.phone && x.phone === y.phone) reasons.push("phone");
  // Одно имя без фамилии («Айгерим») совпадает у разных людей: по нему одному не подсказываем
  const enough = x.tokens.length > 1 || Boolean(x.bin) || Boolean(y.bin);
  if (similarity >= NAME_THRESHOLD && enough) reasons.push("name");
  return reasons.length ? { a: x.party, b: y.party, reasons, similarity } : null;
}

export function findDuplicates(parties: Party[]): { pairs: DuplicatePair[]; truncated: boolean } {
  const blocks = new Map<string, Prepared[]>();
  for (const party of parties) {
    const item: Prepared = {
      party,
      phone: normalizePhone(party.phone),
      bin: normalizeBin(party.bin),
      tokens: nameTokens(party.name),
    };
    // сравниваются только записи с общим ключом: телефон, БИН или начало слова
    const keys = new Set<string>();
    if (item.phone) keys.add(`p:${item.phone}`);
    if (item.bin) keys.add(`b:${item.bin}`);
    for (const token of item.tokens) if (token.length > 2) keys.add(`n:${token.slice(0, 4)}`);
    for (const key of keys) {
      const list = blocks.get(key);
      if (list) list.push(item);
      else blocks.set(key, [item]);
    }
  }

  const seen = new Set<string>();
  const pairs: DuplicatePair[] = [];
  let skipped = false;
  for (const list of blocks.values()) {
    if (list.length > MAX_BLOCK) {
      skipped = true;
      continue;
    }
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const id = [list[i]!.party.id, list[j]!.party.id].sort().join("|");
        if (seen.has(id)) continue;
        seen.add(id);
        const pair = compare(list[i]!, list[j]!);
        if (pair) pairs.push(pair);
      }
    }
  }
  const weight = (p: DuplicatePair) => (p.reasons.includes("bin") ? 300 : p.reasons.includes("phone") ? 200 : 0) + p.similarity;
  pairs.sort((x, y) => weight(y) - weight(x));
  return { pairs: pairs.slice(0, MAX_PAIRS), truncated: skipped || pairs.length > MAX_PAIRS };
}

/** Excel в России и Казахстане часто сохраняет CSV в windows-1251. */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((c) => c.trim()));
}

export const MAX_FILE_ROWS = 5000;

/** Список контрагентов из выгрузки 1С: нужны столбец с названием и, по возможности, БИН/ИИН и телефон. */
export function readParties(text: string): { ok: true; parties: Party[] } | { ok: false; error: string } {
  const clean = text.replace(/^﻿/, "");
  const head = clean.slice(0, clean.indexOf("\n") + 1 || clean.length);
  const delimiter = [";", "\t", ","].sort((a, b) => head.split(b).length - head.split(a).length)[0]!;
  const rows = parseCsv(clean, delimiter);
  const header = (rows[0] ?? []).map((c) => c.trim().toLowerCase());
  const column = (pattern: RegExp) => header.findIndex((h) => pattern.test(h));
  const name = column(/наименование|контрагент|название|фио|name/);
  const bin = column(/бин|иин|bin|iin/);
  const phone = column(/телефон|phone/);
  if (name < 0) return { ok: false, error: "В первой строке нет столбца «Наименование» (или «Контрагент», «Название»)" };
  if (rows.length - 1 > MAX_FILE_ROWS) return { ok: false, error: `Не больше ${MAX_FILE_ROWS} строк за раз` };
  const parties = rows.slice(1).flatMap((r, i): Party[] => {
    const value = (r[name] ?? "").trim();
    if (!value) return [];
    return [{ id: `file:${i + 2}`, origin: "file", name: value.slice(0, 200), bin: bin < 0 ? null : r[bin], phone: phone < 0 ? null : r[phone] }];
  });
  return parties.length ? { ok: true, parties } : { ok: false, error: "В файле нет строк с названием" };
}
