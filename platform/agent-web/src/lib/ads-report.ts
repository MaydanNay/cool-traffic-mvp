/** Отчёт «Реклама»: типы ответа сервиса и чистая логика экрана. */

export type AdsMetrics = {
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  qualified: number;
  purchases: number;
  revenue: number;
  ctr: number | null;
  cpc: number | null;
  lead_rate: number | null;
  cpl: number | null;
  qualified_rate: number | null;
  cpql: number | null;
  purchase_rate: number | null;
  cac: number | null;
  avg_check: number | null;
  roas: number | null;
};

export type AdsRow = AdsMetrics & {
  id: string;
  project_id: string;
  project_name: string;
  campaign_id: string;
  adset_id: string;
  name: string;
  status: string | null;
  daily_budget: number | null;
  budget_scope: "own" | "adsets" | "campaign" | "lifetime" | null;
  reach: number;
};

export type AdsReport = {
  period: { from: string; to: string };
  mock: boolean;
  projects_count: number;
  totals: AdsMetrics;
  other: { leads: number; purchases: number; revenue: number };
  /** Лиды из итогов, для которых кампании в кабинете уже нет. */
  unplaced_leads: number;
  /** Продажи не в тенге: сервис складывает их без пересчёта. */
  foreign_sales: Array<{ currency: string; purchases: number; revenue: number }>;
  rates: Array<{ currency: string; rate: number; date: string | null; source: string }>;
  campaigns: AdsRow[];
  adsets: AdsRow[];
  ads: AdsRow[];
  errors: Array<{ project_id: string; project_name: string; error: string }>;
};

export type AdsLevel = "campaigns" | "adsets" | "ads";
export type AdsParent = { level: "campaigns" | "adsets"; id: string; name: string };

export const PERIODS = [
  { value: "1", label: "Сегодня" },
  { value: "7", label: "7 дней" },
  { value: "14", label: "14 дней" },
  { value: "30", label: "30 дней" },
  { value: "90", label: "90 дней" },
  { value: "365", label: "За год" },
  { value: "all", label: "За всё время" },
  { value: "month", label: "Этот месяц" },
  { value: "prev-month", label: "Прошлый месяц" },
];

const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Границы периода включительно, по календарю пользователя. */
export function periodDates(period: string, today = new Date()): { from: string; to: string } {
  const [y, m, d] = [today.getFullYear(), today.getMonth(), today.getDate()];
  if (period === "month") return { from: isoDay(new Date(y, m, 1)), to: isoDay(today) };
  if (period === "prev-month") {
    return { from: isoDay(new Date(y, m - 1, 1)), to: isoDay(new Date(y, m, 0)) };
  }
  // Meta Ads Insights API ограничивает глубину выборки 37 месяцами — 3 года безопасно укладываются в лимит.
  if (period === "all") return { from: isoDay(new Date(y - 3, m, d)), to: isoDay(today) };
  return { from: isoDay(new Date(y, m, d - (Number(period) - 1))), to: isoDay(today) };
}

/** Короткая подпись диапазона дат для кнопки выбора периода. */
export function formatShortRange(from: string, to: string): string {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from);
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(to);
  if (!m1 || !m2) return "Выбрать период";
  const [, y1, mo1, d1] = m1;
  const [, y2, mo2, d2] = m2;
  if (y1 === y2) return `${d1}.${mo1} – ${d2}.${mo2}`;
  return `${d1}.${mo1}.${y1.slice(2)} – ${d2}.${mo2}.${y2.slice(2)}`;
}

/** Начало и конец выбранных дней по времени пользователя. null: дата не выбрана. */
export function periodBounds(from: string, to: string): { from: string; to: string } | null {
  const [start, end] = [new Date(`${from}T00:00:00`), new Date(`${to}T23:59:59.999`)];
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return { from: start.toISOString(), to: end.toISOString() };
}

/**
 * Ни один кабинет не ответил: нули в карточках выглядели бы как настоящие.
 * Если ответил хотя бы один, его нули настоящие, их показываем.
 */
export function nothingLoaded(report: Pick<AdsReport, "errors" | "projects_count">): boolean {
  return report.errors.length > 0 && report.errors.length >= report.projects_count;
}

/** Строки уровня: внутри выбранной кампании или группы, пустые значения всегда внизу. */
export function selectRows(
  rows: AdsRow[],
  parent: AdsParent | null,
  sort: { key: keyof AdsRow; desc: boolean }
): AdsRow[] {
  const field = parent?.level === "campaigns" ? "campaign_id" : "adset_id";
  const inside = parent ? rows.filter((row) => row[field] === parent.id) : rows;
  return [...inside].sort((a, b) => {
    const [x, y] = [a[sort.key], b[sort.key]];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    const order =
      typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "ru");
    return sort.desc ? -order : order;
  });
}

/**
 * Высота столбца воронки в процентах. Показов в сотни раз больше, чем продаж,
 * поэтому шкала логарифмическая: на обычной все столбцы после первого не видны.
 */
export function funnelHeight(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  return Math.max(4, (Math.log10(value + 1) / Math.log10(max + 1)) * 100);
}
