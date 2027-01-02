/** Подписи и форматы пульта рекламы. Незнакомые значения сервиса показываем как есть. */

const JOB_LABELS: Record<string, string> = {
  rnp: "РНП",
  alerts: "Алерты",
  report: "Недельный отчёт",
  "capi-sync": "Meta CAPI",
  capi_sync: "Meta CAPI", // так задача называется в журнале запусков
  capi: "Meta CAPI",
  playbooks: "База связок",
  weekly_report: "Недельный отчёт",
  leads_webhook: "Приём лидов",
};

const TRIGGER_LABELS: Record<string, string> = { schedule: "По расписанию", cron: "По расписанию", manual: "Вручную" };

const CRM_LABELS: Record<string, string> = { altegio: "Altegio", amocrm: "amoCRM", none: "Без CRM", mock: "Тестовая CRM" };

export const jobLabel = (job: string) => JOB_LABELS[job] ?? job;
export const triggerLabel = (trigger: string) => TRIGGER_LABELS[trigger] ?? trigger;
export const crmLabel = (crm: string | undefined) => CRM_LABELS[crm || "none"] ?? crm ?? "";

const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/**
 * «2026-12-28T03:15:00+00:00» → «28 дек, 08:15» в Алматы.
 * Сервис пишет время в UTC, поэтому моменты с поясом переводим в местное время.
 * timeZone: пояс сервиса рекламы, чтобы время запусков совпадало с расписанием в настройках.
 * Даты и время без пояса показываем как есть.
 */
export function formatStamp(value: string | null | undefined, timeZone?: string): string {
  if (!value) return "—";
  if (/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) return value;
    if (timeZone) {
      try {
        const parts = new Intl.DateTimeFormat("en-GB", {
          timeZone, day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
        }).formatToParts(at);
        const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
        return `${Number(get("day"))} ${MONTHS[Number(get("month")) - 1]}, ${get("hour")}:${get("minute")}`;
      } catch {
        // незнакомый пояс: показываем местное время
      }
    }
    const time = [at.getHours(), at.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
    return `${at.getDate()} ${MONTHS[at.getMonth()]}, ${time}`;
  }
  const m = /^\d{4}-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(value);
  const month = m && MONTHS[Number(m[1]) - 1];
  if (!m || !month) return value;
  return `${Number(m[2])} ${month}${m[3] ? `, ${m[3]}` : ""}`;
}

const CURRENCY_SIGN: Record<string, string> = { KZT: "₸", USD: "$", RUB: "₽", EUR: "€" };

/** «184500», KZT → «184 500 ₸». Без известной валюты остаётся просто число. */
export function formatAmount(value: number | null | undefined, currency?: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value);
  const sign = currency ? (CURRENCY_SIGN[currency] ?? currency) : "";
  return sign ? `${number}\u00a0${sign}` : number;
}

/** Тенге на экране рекламы: копейки нужны только мелким суммам вроде цены клика. */
export function formatTenge(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return formatAmount(Math.abs(value) < 100 ? value : Math.round(value), "KZT");
}

export function formatPercent(value: number | null | undefined): string {
  const number = formatAmount(value);
  return number === "—" ? number : `${number}%`;
}

/** Длительность запуска: «8 с», «2 мин 5 с». */
export function formatDuration(from: string, to: string | null | undefined): string {
  const seconds = Math.round((Date.parse(to ?? "") - Date.parse(from)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  return seconds < 60 ? `${seconds} с` : `${Math.floor(seconds / 60)} мин ${seconds % 60} с`;
}

/**
 * Вчерашняя дата в поясе сервиса рекламы, «2026-12-29».
 * Meta считает день целиком, поэтому за сегодня запускать рано.
 */
export function yesterday(timeZone?: string, now = new Date()): string {
  const format = (zone?: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  let today: string;
  try {
    today = format(timeZone);
  } catch {
    today = format();
  }
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - 1);
  return day.toISOString().slice(0, 10);
}
