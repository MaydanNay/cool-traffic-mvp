/** Настройки сервиса рекламы: расписание, часовой пояс и чат Telegram. */

export type AdsSettings = {
  timezone: string;
  rnp_cron: string;
  alerts_interval_minutes: number;
  report_cron: string;
  scheduler_enabled?: boolean;
  telegram_default_chat_id: string;
  telegram_token_set?: boolean;
};

export type TelegramInfo = {
  configured: boolean;
  ok?: boolean;
  username?: string;
  first_name?: string;
  error?: string;
};

const TELEGRAM_ERRORS: Array<[RegExp, string]> = [
  [/chat not found/i, "Чат не найден. Проверьте ID и добавьте бота в этот чат"],
  [/bot was (kicked|blocked)|not a member/i, "Бота удалили из чата или заблокировали. Добавьте его снова"],
  [/not enough rights|have no rights/i, "У бота нет права писать в этот чат"],
  [/unauthorized/i, "Telegram не принял токен бота"],
  [/соединения с Telegram/i, "Сервер не смог связаться с Telegram. Попробуйте позже"],
];

/** Ошибка сервиса рекламы понятными словами. Незнакомый ответ показываем как есть. */
export function adsServiceError(status: number, error: string): string {
  const known = TELEGRAM_ERRORS.find(([pattern]) => pattern.test(error));
  if (known) return known[1];
  if (/недоступен:/.test(error)) return "Сервис рекламы не отвечает. Проверьте, что он запущен на сервере";
  if (status === 401) return "Сервис рекламы не принял ключ COOL_TRAFFIC_API_KEY";
  return error;
}

export const REPORT_DAYS = [
  { value: "mon", label: "Понедельник" },
  { value: "tue", label: "Вторник" },
  { value: "wed", label: "Среда" },
  { value: "thu", label: "Четверг" },
  { value: "fri", label: "Пятница" },
  { value: "sat", label: "Суббота" },
  { value: "sun", label: "Воскресенье" },
];

export const TIMEZONES = [
  { value: "Asia/Almaty", label: "Алматы, Астана (UTC+5)" },
  { value: "Asia/Tashkent", label: "Ташкент (UTC+5)" },
  { value: "Asia/Yekaterinburg", label: "Екатеринбург (UTC+5)" },
  { value: "Asia/Bishkek", label: "Бишкек (UTC+6)" },
  { value: "Asia/Novosibirsk", label: "Новосибирск (UTC+7)" },
  { value: "Asia/Dubai", label: "Дубай (UTC+4)" },
  { value: "Asia/Tbilisi", label: "Тбилиси (UTC+4)" },
  { value: "Europe/Moscow", label: "Москва (UTC+3)" },
  { value: "Europe/Minsk", label: "Минск (UTC+3)" },
  { value: "Europe/Kyiv", label: "Киев (UTC+2, летом +3)" },
  { value: "Europe/London", label: "Лондон (UTC+0, летом +1)" },
  { value: "UTC", label: "UTC" },
];

/**
 * «30 8 * * *» → 08:30. Сложное расписание (несколько дней, интервалы) форма не показывает:
 * null значит «оставить как есть».
 */
export function parseCron(expr: string, weekly: boolean): { time: string; day: string } | null {
  const [min, hour, dom, month, dow, ...rest] = expr.trim().toLowerCase().split(/\s+/);
  if (rest.length || dom !== "*" || month !== "*" || !/^\d{1,2}$/.test(min) || !/^\d{1,2}$/.test(hour ?? ""))
    return null;
  if (Number(min) > 59 || Number(hour) > 23) return null;
  if (weekly ? !REPORT_DAYS.some((d) => d.value === dow) : dow !== "*") return null;
  return { time: `${hour.padStart(2, "0")}:${min.padStart(2, "0")}`, day: dow };
}

export function toCron(time: string, day = "*"): string {
  const [hour, min] = time.split(":").map(Number);
  return `${min} ${hour} * * ${day}`;
}
