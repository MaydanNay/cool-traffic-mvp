/**
 * Командный ритм и разбор сообщений рабочего Telegram-чата (перенос лучших практик из `team.py` + `rhythm.py`).
 * Хранение изолировано по `workspaceId` в таблице `WorkspaceModule` (`moduleKey = "team_rhythm"`),
 * без изменения схемы БД и без личных переписок/долгов.
 */
import crypto from "node:crypto";
import { enqueueTaskCalendarSyncIfEnabled } from "@/lib/crm-service";
import { callTelegramBotApi, getTelegramTrackerConfig } from "@/lib/integrations/telegram/telegram-task-tracker";
import { prisma } from "@/lib/prisma";
import { clearWorkspaceModuleCache } from "@/lib/workspace-modules";

export const TEAM_RHYTHM_MODULE_KEY = "team_rhythm";
export const DEFAULT_MORNING_POLL_TEXT = "Доброе утро! Над чем сегодня работаете?";
export const DEFAULT_MORNING_POLL_HOUR = 10;
export const DEFAULT_TZ_OFFSET_MINUTES = 300; // Asia/Almaty (UTC+5)
const MAX_STORED_SIGNALS = 40;
const DAY_OFF_SUNDAY = 0; // JS weekday: 0 = Вс, 1 = Пн .. 6 = Сб

export type TeamSignalKind = "done" | "progress" | "problem" | "move_due" | "question";

export type RecurringTaskTemplate = {
  id: string;
  title: string;
  /** Формат правила: `w:1,3,5` (0=Вс, 1=Пн .. 6=Сб) или `m:15` / `m:31` (последний день месяца). */
  rule: string;
  /** Необязательное локальное время дедлайна `HH:MM`. */
  atTime: string | null;
  assigneeUserId: string | null;
  enabled: boolean;
  lastSpawnedDate: string | null;
  createdAt: string;
};

export type TeamSignalRow = {
  id: string;
  kind: TeamSignalKind;
  taskId: string | null;
  taskTitle: string | null;
  authorName: string;
  note: string;
  quote: string;
  topicId: string | null;
  createdAt: string;
  resolved: boolean;
};

export type TeamRhythmConfig = {
  morningPollEnabled: boolean;
  morningPollHour: number;
  morningPollText: string;
  lastMorningPollDate: string | null;
  recurringTasks: RecurringTaskTemplate[];
  recentSignals: TeamSignalRow[];
};

export type LocalDateParts = {
  dateKey: string;
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  weekday: number; // 0=Вс, 1=Пн..6=Сб
  hour: number;
  minute: number;
};

const WEEKDAY_ALIASES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const WEEKDAY_RU_PLURAL: Record<number, string> = {
  0: "воскресеньям",
  1: "понедельникам",
  2: "вторникам",
  3: "средам",
  4: "четвергам",
  5: "пятницам",
  6: "субботам",
};

/**
 * Преобразует строковое правило повторения в канонический формат.
 * Поддерживает: `daily`, список дней (`mon,wed,fri`), `month-15`, `month-last`.
 */
export function parseRecurringRule(raw: string): string | null {
  const cleaned = (raw || "").trim().toLowerCase();
  if (!cleaned) return null;

  if (cleaned === "daily") {
    return "w:1,2,3,4,5,6";
  }

  const monthMatch = cleaned.match(/^month-(\d{1,2}|last)$/);
  if (monthMatch?.[1]) {
    const num = monthMatch[1] === "last" ? 31 : Number(monthMatch[1]);
    if (Number.isInteger(num) && num >= 1 && num <= 31) {
      return `m:${num}`;
    }
    return null;
  }

  const parts = cleaned.split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const days = new Set<number>();
  for (const part of parts) {
    const idx = WEEKDAY_ALIASES[part];
    if (idx === undefined) return null;
    days.add(idx);
  }
  const sorted = Array.from(days).sort((a, b) => a - b);
  return `w:${sorted.join(",")}`;
}

/**
 * Форматирует правило повторения для отображения на русском языке.
 */
export function formatRecurringRuleRu(rule: string, atTime?: string | null): string {
  const [kind, value] = (rule || "").split(":");
  let label = rule;

  if (kind === "m") {
    const num = Number(value);
    label = num === 31 ? "в последний день месяца" : `каждый месяц ${num}-го числа`;
  } else if (kind === "w") {
    if (value === "1,2,3,4,5,6") {
      label = "каждый рабочий день (Пн–Сб)";
    } else if (value === "0,1,2,3,4,5,6") {
      label = "каждый день";
    } else if (value === "1,2,3,4,5") {
      label = "по будням (Пн–Пт)";
    } else {
      const names = (value || "")
        .split(",")
        .map((n) => WEEKDAY_RU_PLURAL[Number(n)])
        .filter(Boolean);
      if (names.length === 1) {
        label = `по ${names[0]}`;
      } else if (names.length > 1) {
        label = `по ${names.slice(0, -1).join(", ")} и ${names[names.length - 1]}`;
      }
    }
  }

  return atTime ? `${label}, к ${atTime}` : label;
}

/**
 * Проверяет и нормализует время дедлайна `HH:MM`.
 */
export function validateAtTime(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/**
 * Возвращает компоненты локальной даты/времени для заданного смещения в минутах.
 */
export function getLocalDateParts(
  date: Date = new Date(),
  tzOffsetMinutes = DEFAULT_TZ_OFFSET_MINUTES
): LocalDateParts {
  const shifted = new Date(date.getTime() + tzOffsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const weekday = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { dateKey, year, month, day, weekday, hour, minute };
}

/**
 * Проверяет, выпадает ли правило повторения на указанный локальный день.
 * Для `m:31` корректно выбирается последний день месяца (28/29/30/31).
 */
export function fallsOnLocalDate(
  rule: string,
  parts: Pick<LocalDateParts, "year" | "month" | "day" | "weekday">
): boolean {
  const [kind, value] = (rule || "").split(":");
  if (kind === "m") {
    const targetDay = Number(value);
    if (!Number.isInteger(targetDay) || targetDay < 1 || targetDay > 31) return false;
    const daysInMonth = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
    return parts.day === Math.min(targetDay, daysInMonth);
  }
  if (kind === "w") {
    const allowed = new Set((value || "").split(",").map((x) => Number(x)));
    return allowed.has(parts.weekday);
  }
  return false;
}

/**
 * Вычисляет UTC `Date` дедлайна на указанный локальный день (по умолчанию 18:00).
 */
export function computeDueAtForLocalDay(
  parts: Pick<LocalDateParts, "year" | "month" | "day">,
  atTime?: string | null,
  tzOffsetMinutes = DEFAULT_TZ_OFFSET_MINUTES
): Date {
  const valid = validateAtTime(atTime);
  const hh = valid ? Number(valid.slice(0, 2)) : 18;
  const mm = valid ? Number(valid.slice(3, 5)) : 0;
  const utcMs =
    Date.UTC(parts.year, parts.month - 1, parts.day, hh, mm, 0, 0) -
    tzOffsetMinutes * 60_000;
  return new Date(utcMs);
}

/**
 * Фильтрует короткие подтверждения («ок», «принял», «+», «👍»),
 * чтобы бот не создавал шумные сигналы и лишние задачи.
 */
export function isAcknowledgementOnly(text: string): boolean {
  const cleaned = (text || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[.!,;:()]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return true;
  if (/^[+👍👌🤝✅]+$/u.test(cleaned)) return true;

  const exact = new Set([
    "ок",
    "ok",
    "окей",
    "okay",
    "хорошо",
    "принял",
    "приняла",
    "принято",
    "понял",
    "поняла",
    "понятно",
    "ясно",
    "да",
    "угу",
    "ага",
    "супер",
    "отлично",
    "спасибо",
    "благодарю",
    "рахмет",
    "ладно",
    "договорились",
  ]);
  return exact.has(cleaned);
}

function findBestMatchingTask(
  text: string,
  openTasks: Array<{ id: string; title: string; assigneeName?: string | null }>
): { id: string; title: string } | null {
  if (!openTasks.length) return null;
  const normalizeWords = (s: string) =>
    new Set(
      (s || "")
        .toLowerCase()
        .replace(/ё/g, "е")
        .replace(/[^a-zа-я0-9]+/gi, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4)
    );

  const msgWords = normalizeWords(text);
  if (!msgWords.size) return null;

  let best: { id: string; title: string; score: number } | null = null;
  for (const t of openTasks) {
    const titleWords = normalizeWords(t.title);
    let score = 0;
    for (const w of titleWords) {
      if (msgWords.has(w)) score += 1;
      else {
        const stem = w.slice(0, Math.min(5, w.length));
        if (stem.length >= 4) {
          for (const mw of msgWords) {
            if (mw.startsWith(stem)) {
              score += 0.7;
              break;
            }
          }
        }
      }
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { id: t.id, title: t.title, score };
    }
  }
  return best && best.score >= 0.7 ? { id: best.id, title: best.title } : null;
}

/**
 * Детерминированный разбор сообщения в рабочем Telegram-чате (6 классов из `team.py`).
 */
export function analyzeTeamMessageDeterministic(params: {
  text: string;
  openTasks: Array<{ id: string; title: string; assigneeName?: string | null }>;
  isReplyToMorningPoll?: boolean;
}): {
  kind: TeamSignalKind | "ignore";
  taskId: string | null;
  taskTitle: string | null;
  note: string;
} {
  const raw = (params.text || "").trim();
  if (!raw || isAcknowledgementOnly(raw)) {
    return { kind: "ignore", taskId: null, taskTitle: null, note: "" };
  }

  const lower = raw.toLowerCase().replace(/ё/g, "е");
  const matched = findBestMatchingTask(raw, params.openTasks);
  const shortNote = raw.replace(/\s+/g, " ").slice(0, 180);

  if (
    /(проблем|блокер|не получаетс|застрял|ошибк|не работа|сломалос|не смогу|отказыва|не дает)/i.test(
      lower
    )
  ) {
    return {
      kind: "problem",
      taskId: matched?.id ?? null,
      taskTitle: matched?.title ?? null,
      note: shortNote,
    };
  }

  if (
    /(перенес|не успева|сдвин|отлож|позже сдела|только завтра|до завтра перенес)/i.test(
      lower
    )
  ) {
    return {
      kind: "move_due",
      taskId: matched?.id ?? null,
      taskTitle: matched?.title ?? null,
      note: shortNote,
    };
  }

  if (
    /(готово|сделал|сделала|выполнил|выполнила|закрыл|закрыла|отправил|отправила|выложил|выложила|завершил|завершила|готова)/i.test(
      lower
    )
  ) {
    return {
      kind: "done",
      taskId: matched?.id ?? null,
      taskTitle: matched?.title ?? null,
      note: shortNote,
    };
  }

  if (
    params.isReplyToMorningPoll ||
    /(работаю над|в процессе|делаю|сегодня займусь|почти готово|в работе|занимаюсь)/i.test(
      lower
    )
  ) {
    return {
      kind: "progress",
      taskId: matched?.id ?? null,
      taskTitle: matched?.title ?? null,
      note: shortNote,
    };
  }

  if (
    raw.endsWith("?") &&
    /(подскажите|можно ли|уточните|нужно ли|когда|как сделать|кто|где)/i.test(lower)
  ) {
    return {
      kind: "question",
      taskId: matched?.id ?? null,
      taskTitle: matched?.title ?? null,
      note: shortNote,
    };
  }

  return { kind: "ignore", taskId: null, taskTitle: null, note: "" };
}

function defaultConfig(): TeamRhythmConfig {
  return {
    morningPollEnabled: false,
    morningPollHour: DEFAULT_MORNING_POLL_HOUR,
    morningPollText: DEFAULT_MORNING_POLL_TEXT,
    lastMorningPollDate: null,
    recurringTasks: [],
    recentSignals: [],
  };
}

function normalizeConfig(raw: unknown): TeamRhythmConfig {
  const base = defaultConfig();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const r = raw as Record<string, unknown>;

  const morningPollHour =
    typeof r.morningPollHour === "number" && Number.isFinite(r.morningPollHour)
      ? Math.min(12, Math.max(7, Math.trunc(r.morningPollHour)))
      : DEFAULT_MORNING_POLL_HOUR;

  const morningPollText =
    typeof r.morningPollText === "string" && r.morningPollText.trim()
      ? r.morningPollText.trim().slice(0, 400)
      : DEFAULT_MORNING_POLL_TEXT;

  const recurringTasks: RecurringTaskTemplate[] = Array.isArray(r.recurringTasks)
    ? r.recurringTasks
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
        .map((t) => ({
          id: typeof t.id === "string" ? t.id : crypto.randomUUID(),
          title: typeof t.title === "string" ? t.title.slice(0, 200) : "Задача",
          rule: typeof t.rule === "string" ? t.rule : "w:1,2,3,4,5,6",
          atTime: validateAtTime(t.atTime),
          assigneeUserId:
            typeof t.assigneeUserId === "string" && t.assigneeUserId.trim()
              ? t.assigneeUserId.trim()
              : null,
          enabled: t.enabled !== false,
          lastSpawnedDate:
            typeof t.lastSpawnedDate === "string" ? t.lastSpawnedDate : null,
          createdAt:
            typeof t.createdAt === "string" ? t.createdAt : new Date().toISOString(),
        }))
        .slice(0, 50)
    : [];

  const allowedKinds = new Set<TeamSignalKind>([
    "done",
    "progress",
    "problem",
    "move_due",
    "question",
  ]);
  const recentSignals: TeamSignalRow[] = Array.isArray(r.recentSignals)
    ? r.recentSignals
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
        .filter((s) => allowedKinds.has(s.kind as TeamSignalKind))
        .map((s) => ({
          id: typeof s.id === "string" ? s.id : crypto.randomUUID(),
          kind: s.kind as TeamSignalKind,
          taskId: typeof s.taskId === "string" ? s.taskId : null,
          taskTitle: typeof s.taskTitle === "string" ? s.taskTitle : null,
          authorName:
            typeof s.authorName === "string" && s.authorName.trim()
              ? s.authorName.trim().slice(0, 100)
              : "Участник",
          note: typeof s.note === "string" ? s.note.slice(0, 300) : "",
          quote: typeof s.quote === "string" ? s.quote.slice(0, 500) : "",
          topicId: typeof s.topicId === "string" ? s.topicId : null,
          createdAt:
            typeof s.createdAt === "string" ? s.createdAt : new Date().toISOString(),
          resolved: s.resolved === true,
        }))
        .slice(0, MAX_STORED_SIGNALS)
    : [];

  return {
    morningPollEnabled: r.morningPollEnabled === true,
    morningPollHour,
    morningPollText,
    lastMorningPollDate:
      typeof r.lastMorningPollDate === "string" ? r.lastMorningPollDate : null,
    recurringTasks,
    recentSignals,
  };
}

/**
 * Выполняет операцию read-modify-write над `team_rhythm` под транзакционной блокировкой Postgres,
 * чтобы параллельные вебхуки Telegram не затирали друг другу сигналы и шаблоны.
 */
async function withWorkspaceRhythmLock<T>(
  workspaceId: string,
  fn: (tx: typeof prisma) => Promise<T>
): Promise<T> {
  const canLock =
    typeof prisma.$transaction === "function" &&
    typeof prisma.$executeRaw === "function";
  if (!canLock) {
    return fn(prisma);
  }
  const lockKey = `team_rhythm:${workspaceId}`;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    return fn(tx as unknown as typeof prisma);
  });
}

async function readRhythmConfigWithClient(
  db: typeof prisma,
  workspaceId: string
): Promise<TeamRhythmConfig> {
  const row = await db.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: {
        workspaceId,
        moduleKey: TEAM_RHYTHM_MODULE_KEY,
      },
    },
    select: { config: true },
  });
  return normalizeConfig(row?.config);
}

async function writeRhythmConfigWithClient(
  db: typeof prisma,
  workspaceId: string,
  next: TeamRhythmConfig
): Promise<TeamRhythmConfig> {
  const normalized = normalizeConfig(next);
  await db.workspaceModule.upsert({
    where: {
      workspaceId_moduleKey: {
        workspaceId,
        moduleKey: TEAM_RHYTHM_MODULE_KEY,
      },
    },
    create: {
      workspaceId,
      moduleKey: TEAM_RHYTHM_MODULE_KEY,
      enabled: true,
      config: normalized as never,
    },
    update: {
      enabled: true,
      config: normalized as never,
    },
  });
  clearWorkspaceModuleCache();
  return normalized;
}

/**
 * Загружает настройки командного ритма для воркспейса.
 */
export async function getTeamRhythmConfig(
  workspaceId: string
): Promise<TeamRhythmConfig> {
  return readRhythmConfigWithClient(prisma, workspaceId);
}

/**
 * Сохраняет настройки командного ритма в `WorkspaceModule`.
 */
export async function saveTeamRhythmConfig(
  workspaceId: string,
  next: TeamRhythmConfig
): Promise<TeamRhythmConfig> {
  return withWorkspaceRhythmLock(workspaceId, (tx) =>
    writeRhythmConfigWithClient(tx, workspaceId, next)
  );
}

/**
 * Добавляет новый сигнал из рабочего чата в начало списка (храним до 40 последних).
 */
export async function appendTeamSignal(
  workspaceId: string,
  signal: Omit<TeamSignalRow, "id" | "createdAt" | "resolved">
): Promise<TeamSignalRow> {
  return withWorkspaceRhythmLock(workspaceId, async (tx) => {
    const cfg = await readRhythmConfigWithClient(tx, workspaceId);
    const row: TeamSignalRow = {
      ...signal,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      resolved: false,
    };
    cfg.recentSignals = [row, ...cfg.recentSignals].slice(0, MAX_STORED_SIGNALS);
    await writeRhythmConfigWithClient(tx, workspaceId, cfg);
    return row;
  });
}

/**
 * Отмечает сигнал из рабочего чата обработанным.
 */
export async function resolveTeamSignal(
  workspaceId: string,
  signalId: string
): Promise<boolean> {
  return withWorkspaceRhythmLock(workspaceId, async (tx) => {
    const cfg = await readRhythmConfigWithClient(tx, workspaceId);
    let changed = false;
    cfg.recentSignals = cfg.recentSignals.map((s) => {
      if (s.id === signalId && !s.resolved) {
        changed = true;
        return { ...s, resolved: true };
      }
      return s;
    });
    if (changed) {
      await writeRhythmConfigWithClient(tx, workspaceId, cfg);
    }
    return changed;
  });
}

/**
 * Выполняет один тик командного ритма: создаёт повторяющиеся задачи на сегодня
 * и отправляет утренний опрос (Пн–Сб).
 */
export async function runTeamRhythmTick(params: {
  workspaceId: string;
  now?: Date;
  forcePoll?: boolean;
  forceRecurring?: boolean;
}): Promise<{ spawnedTasks: number; pollSent: boolean; errors: string[] }> {
  const now = params.now ?? new Date();
  const parts = getLocalDateParts(now);
  const cfg = await getTeamRhythmConfig(params.workspaceId);
  const tgCfg = await getTelegramTrackerConfig(params.workspaceId);

  let spawnedTasks = 0;
  let pollSent = false;
  let dirty = false;
  const errors: string[] = [];

  // 1. Повторяющиеся задачи (создаём только те, которые действительно выпадают на сегодня)
  for (const tpl of cfg.recurringTasks) {
    if (!tpl.enabled) continue;
    const dueToday = fallsOnLocalDate(tpl.rule, parts);
    const shouldSpawn = dueToday && tpl.lastSpawnedDate !== parts.dateKey;

    if (!shouldSpawn) continue;

    try {
      const dueAt = computeDueAtForLocalDay(parts, tpl.atTime);
      const task = await prisma.crmTask.create({
        data: {
          workspaceId: params.workspaceId,
          title: tpl.title,
          dueAt,
          assignedToId: tpl.assigneeUserId,
        },
      });
      await enqueueTaskCalendarSyncIfEnabled(params.workspaceId, task, false);
      tpl.lastSpawnedDate = parts.dateKey;
      spawnedTasks += 1;
      dirty = true;

      if (tgCfg.botToken && tgCfg.chatId) {
        const res = await callTelegramBotApi(tgCfg.botToken, "sendMessage", {
          chat_id: tgCfg.chatId,
          text: `🔁 Регулярная задача: ${task.title}\nСрок: ${dueAt.toLocaleString("ru-RU")}`,
          reply_markup: {
            inline_keyboard: [
              [
                { text: "✅ Сделано", callback_data: `task_done:${task.id}` },
                { text: "⏰ +24ч", callback_data: `task_snooze:${task.id}:24h` },
              ],
            ],
          },
        });
        if (!res.ok) errors.push(res.error || "Ошибка отправки регулярной задачи");
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  // 2. Утренний опрос («Над чем сегодня работаете?»)
  const shouldSendPoll =
    params.forcePoll ||
    (cfg.morningPollEnabled &&
      parts.weekday !== DAY_OFF_SUNDAY &&
      parts.hour >= cfg.morningPollHour &&
      parts.hour < 12 &&
      cfg.lastMorningPollDate !== parts.dateKey);

  if (shouldSendPoll) {
    if (tgCfg.botToken && tgCfg.chatId) {
      const openTasks = await prisma.crmTask.findMany({
        where: { workspaceId: params.workspaceId, completed: false },
        orderBy: [{ dueAt: "asc" }, { createdAt: "desc" }],
        take: 8,
        select: { title: true, dueAt: true },
      });
      const lines = [cfg.morningPollText || DEFAULT_MORNING_POLL_TEXT];
      if (openTasks.length > 0) {
        lines.push("", "Открытые задачи:");
        for (const t of openTasks) {
          const due = t.dueAt
            ? ` (до ${t.dueAt.toLocaleDateString("ru-RU")})`
            : "";
          lines.push(`• ${t.title}${due}`);
        }
      }
      const res = await callTelegramBotApi(tgCfg.botToken, "sendMessage", {
        chat_id: tgCfg.chatId,
        text: lines.join("\n"),
      });
      if (res.ok) {
        cfg.lastMorningPollDate = parts.dateKey;
        pollSent = true;
        dirty = true;
      } else {
        errors.push(res.error || "Ошибка отправки утреннего опроса");
      }
    } else if (params.forcePoll) {
      errors.push("Не настроен Telegram-бот или chatId рабочего чата");
    }
  }

  if (dirty) {
    await withWorkspaceRhythmLock(params.workspaceId, async (tx) => {
      const latest = await readRhythmConfigWithClient(tx, params.workspaceId);
      const spawnedDates = new Map(
        cfg.recurringTasks.map((t) => [t.id, t.lastSpawnedDate])
      );
      latest.recurringTasks = latest.recurringTasks.map((t) => {
        const nextDate = spawnedDates.get(t.id);
        return nextDate ? { ...t, lastSpawnedDate: nextDate } : t;
      });
      if (pollSent && cfg.lastMorningPollDate) {
        latest.lastMorningPollDate = cfg.lastMorningPollDate;
      }
      await writeRhythmConfigWithClient(tx, params.workspaceId, latest);
    });
  }

  return { spawnedTasks, pollSent, errors };
}
