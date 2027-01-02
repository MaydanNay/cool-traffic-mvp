import { formatAmount } from "@/lib/ads-format";

/** Итог запуска: у каждой задачи сервиса рекламы свой набор полей, часть есть только сразу после запуска. */
export type RunResult = {
  error?: string;
  projects?: Record<string, Record<string, unknown>>;
  errors?: Record<string, string>;
  skipped?: Record<string, string>;
};

export type RunRow = {
  id: number;
  job: string;
  trigger: string;
  started_at: string;
  finished_at?: string | null;
  status: string;
  summary?: RunResult | null;
};

const ALERTS: Record<string, string> = {
  high_cpl: "Высокая цена лида",
  budget_exhausted: "Бюджет исчерпан",
  low_budget: "Бюджет на исходе",
  ads_disapproved: "Отклонённые объявления",
  no_leads: "Нет лидов",
  account_disabled: "Кабинет заблокирован",
  account_unsettled: "Проблема с оплатой",
  account_status: "Статус кабинета",
  meta_api_error: "Ошибка Meta API",
};

const DELIVERY: Record<string, string> = {
  sent: "Отправлено в Telegram",
  mock: "Тестовый режим, в Telegram не отправлено",
  dry_run: "Тестовый режим, в Telegram не отправлено",
  failed: "Не удалось отправить в Telegram",
  nothing_to_send: "Новых сообщений нет",
};

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const count = (value: unknown) =>
  Array.isArray(value) ? value.length : typeof value === "number" ? value : 0;

export type RunBlock = { id: string; lines: string[]; warnings: string[]; text?: string; rows?: RnpRow[] };
export type RnpRow = {
  date: string;
  action: string;
  row?: number | null;
  data: Record<string, number | null> | null;
};

const ROW_ACTION: Record<string, string> = {
  inserted: "добавлена",
  updated: "обновлена",
  dry_run: "тест, не записана",
};
export const rowAction = (action: string) => ROW_ACTION[action] ?? action;

/** Что показать по каждому проекту: готовые строки на русском, предупреждения, текст отчёта и строки РНП. */
export function describeRun(jobRaw: string, result: RunResult): RunBlock[] {
  const job = jobRaw.replace("_", "-");
  return Object.entries(result.projects ?? {}).map(([id, p]) => {
    const block: RunBlock = { id, lines: [], warnings: [] };
    const delivery = typeof p.delivery === "string" ? (DELIVERY[p.delivery] ?? p.delivery) : null;

    if (job === "rnp") {
      block.rows = list(p.rows).map((row) => {
        const r = row as { date?: unknown; action?: unknown; row?: unknown; data?: RnpRow["data"] };
        return {
          date: String(r.date ?? ""),
          action: String(r.action ?? ""),
          row: typeof r.row === "number" ? r.row : null,
          data: r.data ?? null,
        };
      });
      if (!block.rows.length) block.lines.push("Строк не записано");
      block.warnings = list(p.warnings).map(String);
    } else if (job === "alerts") {
      const sent = new Set(list(p.sent).map(String));
      const found = list(p.detected).map(String);
      if (!found.length) block.lines.push("Проблем не найдено");
      for (const type of found) {
        block.lines.push((ALERTS[type] ?? type) + (sent.has(type) ? "" : ", уже сообщали"));
      }
      if (delivery && found.length) block.lines.push(delivery);
      block.warnings = list(p.check_errors).map(String);
    } else if (job === "report") {
      if (delivery) block.lines.push(delivery);
      if (p.text_source === "fallback") block.lines.push("AI не ответил, отчёт собран по шаблону");
      if (typeof p.text === "string" && p.text) block.text = p.text;
      else block.lines.push("Текст отчёта смотрите в «Сообщениях»");
    } else if (job === "capi-sync") {
      block.lines.push(`Отправлено событий: ${count(p.sent)}`);
      if (count(p.duplicate)) block.lines.push(`Уже были отправлены: ${count(p.duplicate)}`);
      if (count(p.mock) + count(p.dry_run))
        block.lines.push(`Тестовый режим, не отправлено: ${count(p.mock) + count(p.dry_run)}`);
      if (count(p.failed)) block.warnings.push(`Meta не приняла: ${count(p.failed)}`);
    } else if (job === "playbooks") {
      block.lines.push(
        `Объявлений найдено: ${formatAmount(count(p.fetched))}, сохранено: ${formatAmount(count(p.saved))}`
      );
    }
    return block;
  });
}

/** Ошибки по проектам. Ключ вида «проект:событие» сводим к проекту. */
export const runErrors = (result: RunResult) =>
  Object.entries(result.errors ?? {}).map(([key, text]) => ({ id: key.split(":")[0], text: String(text) }));
