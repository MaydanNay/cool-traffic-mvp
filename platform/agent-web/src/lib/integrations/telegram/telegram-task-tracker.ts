import { prisma } from "@/lib/prisma";
import { enqueueTaskCalendarSyncIfEnabled } from "@/lib/crm-service";
import {
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
  listKnownWorkspaces,
} from "@/lib/workspace-modules";

export type TelegramTrackerConfig = {
  enabled: boolean;
  chatId: string;
  managerChatId: string;
  botTokenRef: string;
  botToken: string;
  botUsername: string;
  reminderCooldownHours: number;
  draftTtlHours: number;
};

export type ParsedTaskDraft = {
  title: string;
  assigneeHandle: string | null;
  dueAt: Date | null;
  confidence: number;
  usedFallback: boolean;
};

function readPositiveNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function resolveEnvTokenByRef(ref: string): string {
  const cleanRef = ref.trim();
  if (!cleanRef || !/^[A-Z0-9_]+$/.test(cleanRef)) return "";
  return (process.env[cleanRef] || "").trim();
}

/**
 * Загружает конфигурацию модуля telegram_task_tracker для воркспейса.
 * botTokenRef — только имя переменной окружения (без хранения секрета в БД).
 */
export async function getTelegramTrackerConfig(
  workspaceId: string
): Promise<TelegramTrackerConfig> {
  const enabled = await isWorkspaceModuleEnabled(workspaceId, "telegram_task_tracker", {
    fallback: false,
  });
  const cfg = await getWorkspaceModuleConfig(workspaceId, "telegram_task_tracker");

  const chatId = typeof cfg?.chatId === "string" ? cfg.chatId.trim() : "";
  const managerChatId =
    typeof cfg?.managerChatId === "string" ? cfg.managerChatId.trim() : "";
  const botTokenRef =
    typeof cfg?.botTokenRef === "string" && cfg.botTokenRef.trim()
      ? cfg.botTokenRef.trim()
      : "TELEGRAM_TRACKER_BOT_TOKEN";
  const botUsername =
    typeof cfg?.botUsername === "string" ? cfg.botUsername.trim().replace(/^@/, "") : "";

  const botToken =
    resolveEnvTokenByRef(botTokenRef) ||
    (process.env.TELEGRAM_TRACKER_BOT_TOKEN || "").trim() ||
    (process.env.CLIENT_BOT_TOKEN || "").trim();

  return {
    enabled,
    chatId,
    managerChatId,
    botTokenRef,
    botToken,
    botUsername,
    reminderCooldownHours: readPositiveNumber(cfg?.reminderCooldownHours, 4, 0.25, 168),
    draftTtlHours: readPositiveNumber(cfg?.draftTtlHours, 24, 1, 168),
  };
}

/**
 * Определяет workspaceId по входящему chatId из Telegram среди включённых модулей.
 */
export async function resolveWorkspaceByTelegramChatId(
  chatId: string
): Promise<string | null> {
  const cleanChatId = chatId.trim();
  if (!cleanChatId) return null;

  const rows = await prisma.workspaceModule.findMany({
    where: { moduleKey: "telegram_task_tracker", enabled: true },
    select: { workspaceId: true, config: true },
  });

  for (const r of rows) {
    const cfg = (r.config || {}) as Record<string, unknown>;
    const cId = typeof cfg.chatId === "string" ? cfg.chatId.trim() : "";
    const mId = typeof cfg.managerChatId === "string" ? cfg.managerChatId.trim() : "";
    if (cId === cleanChatId || mId === cleanChatId) {
      return r.workspaceId;
    }
  }
  return null;
}

export function shouldParseAsTaskMessage(text: string, botUsername?: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^\/task(?:@\w+)?(?:\s|$)/i.test(trimmed)) return true;
  if (botUsername && new RegExp(`@${botUsername}\\b`, "i").test(trimmed)) return true;
  // Упоминание @username + осмысленное действие
  if (/@[a-zA-Z0-9_]{3,}/.test(trimmed) && trimmed.length >= 10) return true;
  return false;
}

/**
 * Детерминированный парсер задачи из текста (fallback, когда LLM недоступен или вернул невалидный ответ).
 */
export function parseTaskDeterministic(
  rawText: string,
  botUsername?: string,
  now = new Date()
): ParsedTaskDraft {
  let text = rawText.trim();
  text = text.replace(/^\/task(?:@\w+)?\s*/i, "");
  if (botUsername) {
    text = text.replace(new RegExp(`@${botUsername}\\b`, "gi"), "").trim();
  }

  let assigneeHandle: string | null = null;
  const handleMatch = text.match(/@([a-zA-Z0-9_]{3,32})/);
  if (handleMatch) {
    assigneeHandle = handleMatch[1].toLowerCase();
    text = text.replace(handleMatch[0], "").trim();
  }

  let dueAt: Date | null = null;
  const lower = text.toLowerCase();

  const inHoursMatch = lower.match(/через\s+(\d+)\s*(?:ч|час|часа|часов)\b/);
  if (inHoursMatch) {
    const hrs = Math.min(720, Math.max(1, Number(inHoursMatch[1])));
    dueAt = new Date(now.getTime() + hrs * 3600_000);
  } else if (/\bпослезавтра\b/.test(lower)) {
    dueAt = new Date(now.getTime() + 48 * 3600_000);
  } else if (/\bзавтра\b/.test(lower)) {
    dueAt = new Date(now.getTime() + 24 * 3600_000);
  } else if (/\bсегодня\b/.test(lower)) {
    dueAt = new Date(now.getTime() + 4 * 3600_000);
  }

  const timeMatch = lower.match(/\b(\d{1,2}):(\d{2})\b/);
  if (timeMatch) {
    const hh = Math.min(23, Math.max(0, Number(timeMatch[1])));
    const mm = Math.min(59, Math.max(0, Number(timeMatch[2])));
    const base = dueAt ? new Date(dueAt) : new Date(now);
    base.setHours(hh, mm, 0, 0);
    if (!dueAt && base.getTime() <= now.getTime()) {
      base.setDate(base.getDate() + 1);
    }
    dueAt = base;
  }

  const cleanedTitle = text.replace(/\s+/g, " ").trim().slice(0, 200);
  const title = cleanedTitle || "Задача из Telegram";
  const hasAssignee = Boolean(assigneeHandle);
  const hasDue = Boolean(dueAt);
  const confidence =
    cleanedTitle.length >= 4 && hasAssignee && hasDue
      ? 0.85
      : cleanedTitle.length >= 4 && (hasAssignee || hasDue)
        ? 0.65
        : 0.4;

  return {
    title,
    assigneeHandle,
    dueAt,
    confidence,
    usedFallback: true,
  };
}

/**
 * Парсит задачу через LLM (строгий JSON) с автоматическим fallback на регулярки.
 */
export async function parseTaskMessageWithLlm(
  rawText: string,
  botUsername?: string,
  now = new Date()
): Promise<ParsedTaskDraft> {
  const apiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (!apiKey) {
    return parseTaskDeterministic(rawText, botUsername, now);
  }

  const baseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1")
    .trim()
    .replace(/\/$/, "");
  const model = (process.env.OPENAI_CHAT_MODEL || "gpt-4o-mini").trim();

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "Извлеки задачу из сообщения рабочего чата. Верни строго JSON: " +
              '{"title": string, "assigneeHandle": string|null, "dueAtIso": string|null, "confidence": number}. ' +
              `Текущее время UTC: ${now.toISOString()}. Если срок не указан, dueAtIso = null. ` +
              "assigneeHandle без символа @.",
          },
          { role: "user", content: rawText.slice(0, 1000) },
        ],
      }),
      signal: AbortSignal.timeout(8_000),
    });

    if (!res.ok) {
      return parseTaskDeterministic(rawText, botUsername, now);
    }

    const data = (await res.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: string } }>;
    } | null;
    const rawContent = data?.choices?.[0]?.message?.content;
    if (!rawContent) {
      return parseTaskDeterministic(rawText, botUsername, now);
    }

    const parsed = JSON.parse(rawContent) as Record<string, unknown>;
    const title = typeof parsed.title === "string" ? parsed.title.trim().slice(0, 200) : "";
    if (!title) {
      return parseTaskDeterministic(rawText, botUsername, now);
    }

    const assigneeHandle =
      typeof parsed.assigneeHandle === "string" && parsed.assigneeHandle.trim()
        ? parsed.assigneeHandle.trim().replace(/^@/, "").toLowerCase()
        : null;

    let dueAt: Date | null = null;
    if (typeof parsed.dueAtIso === "string" && parsed.dueAtIso.trim()) {
      const d = new Date(parsed.dueAtIso.trim());
      if (!Number.isNaN(d.getTime())) dueAt = d;
    }

    const confidence =
      typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
        ? Math.min(1, Math.max(0, parsed.confidence))
        : 0.7;

    return { title, assigneeHandle, dueAt, confidence, usedFallback: false };
  } catch {
    return parseTaskDeterministic(rawText, botUsername, now);
  }
}

export async function callTelegramBotApi(
  botToken: string,
  method: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: number; retryAfter?: number; error?: string }> {
  if (!botToken) {
    return { ok: false, status: 0, error: "Bot token не настроен" };
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      parameters?: { retry_after?: number };
    };

    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        status: res.status,
        retryAfter: data.parameters?.retry_after,
        error: data.description || `Telegram HTTP ${res.status}`,
      };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function downloadTelegramVoiceAsBase64(
  botToken: string,
  fileId: string
): Promise<string | null> {
  if (!botToken || !fileId) return null;
  try {
    const infoRes = await fetch(
      `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(fileId)}`,
      { signal: AbortSignal.timeout(10_000) }
    );
    const info = (await infoRes.json().catch(() => null)) as {
      ok?: boolean;
      result?: { file_path?: string; file_size?: number };
    } | null;
    const filePath = info?.result?.file_path;
    const fileSize = info?.result?.file_size ?? 0;
    if (!infoRes.ok || !info?.ok || !filePath || fileSize > 10 * 1024 * 1024) {
      return null;
    }
    const fileRes = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!fileRes.ok) return null;
    const ab = await fileRes.arrayBuffer();
    if (ab.byteLength <= 0 || ab.byteLength > 10 * 1024 * 1024) return null;
    return Buffer.from(ab).toString("base64");
  } catch {
    return null;
  }
}

/**
 * Создаёт черновик задачи из входящего сообщения Telegram и отправляет inline-кнопки подтверждения.
 */
export async function ingestTelegramTaskMessage(params: {
  workspaceId: string;
  chatId: string;
  messageId: string;
  text: string;
  config: TelegramTrackerConfig;
  messageThreadId?: number;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const parsed = await parseTaskMessageWithLlm(params.text, params.config.botUsername, now);

  let assigneeUserId: string | null = null;
  if (parsed.assigneeHandle) {
    const user = await prisma.tenantUser.findFirst({
      where: {
        workspaceId: params.workspaceId,
        active: true,
        telegramUsername: { equals: parsed.assigneeHandle, mode: "insensitive" },
      },
      select: { id: true },
    });
    if (user) assigneeUserId = user.id;
  }

  const needsClarification = parsed.confidence < 0.6 || !assigneeUserId;
  const expiresAt = new Date(now.getTime() + params.config.draftTtlHours * 3600_000);

  // Идемпотентная запись черновика по (workspaceId, chatId, messageId)
  const existing = await prisma.taskDraft.findUnique({
    where: {
      workspaceId_chatId_messageId: {
        workspaceId: params.workspaceId,
        chatId: params.chatId,
        messageId: params.messageId,
      },
    },
  });
  if (existing) {
    return { ok: true as const, duplicate: true, draft: existing };
  }

  const draft = await prisma.taskDraft.create({
    data: {
      workspaceId: params.workspaceId,
      chatId: params.chatId,
      messageId: params.messageId,
      rawText: params.text.slice(0, 2000),
      title: parsed.title,
      assigneeUserId,
      assigneeHandle: parsed.assigneeHandle,
      dueAt: parsed.dueAt,
      confidence: parsed.confidence,
      needsClarification,
      status: "pending",
      expiresAt,
    },
  });

  if (params.config.botToken) {
    const lines = [
      `📝 Черновик задачи: ${draft.title}`,
      draft.assigneeHandle
        ? `Исполнитель: @${draft.assigneeHandle}${assigneeUserId ? "" : " (не привязан в CRM)"}`
        : "Исполнитель: не указан",
      draft.dueAt ? `Срок: ${draft.dueAt.toLocaleString("ru-RU")}` : "Срок: не указан",
    ];
    if (needsClarification) {
      lines.push("⚠️ Требуется уточнение или привязка исполнителя.");
    }

    await callTelegramBotApi(params.config.botToken, "sendMessage", {
      chat_id: params.chatId,
      ...(params.messageThreadId ? { message_thread_id: params.messageThreadId } : {}),
      text: lines.join("\n"),
      reply_to_message_id: Number(params.messageId) || undefined,
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✅ Подтвердить", callback_data: `task_confirm:${draft.id}` },
            { text: "❌ Отменить", callback_data: `task_cancel:${draft.id}` },
          ],
        ],
      },
    });
  }

  return { ok: true as const, duplicate: false, draft };
}

/**
 * Подтверждает черновик и создаёт CrmTask (идемпотентно — повторный вызов не создаст дубликат).
 */
export async function confirmTaskDraft(params: {
  draftId: string;
  workspaceId?: string;
  assigneeUserIdOverride?: string | null;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const draft = await prisma.taskDraft.findUnique({ where: { id: params.draftId } });
  if (!draft || (params.workspaceId && draft.workspaceId !== params.workspaceId)) {
    return { ok: false as const, status: 404, code: "not_found", message: "Черновик не найден" };
  }

  if (draft.status !== "pending") {
    return {
      ok: true as const,
      alreadyProcessed: true,
      status: draft.status,
      taskId: draft.confirmedTaskId,
      message: "Уже обработано",
    };
  }

  if (draft.expiresAt.getTime() <= now.getTime()) {
    await prisma.taskDraft.updateMany({
      where: { id: draft.id, status: "pending" },
      data: { status: "expired", resolvedAt: now },
    });
    return { ok: false as const, status: 410, code: "expired", message: "Срок черновика истёк" };
  }

  const assignedToId =
    params.assigneeUserIdOverride !== undefined
      ? params.assigneeUserIdOverride
      : draft.assigneeUserId;

  if (assignedToId) {
    const validUser = await prisma.tenantUser.findFirst({
      where: { id: assignedToId, workspaceId: draft.workspaceId, active: true },
      select: { id: true },
    });
    if (!validUser) {
      return {
        ok: false as const,
        status: 404,
        code: "assignee_not_found",
        message: "Указанный исполнитель не найден в workspace",
      };
    }
  }

  // Атомарный захват pending -> confirmed защищает от гонки двух одновременных нажатий
  const claimed = await prisma.taskDraft.updateMany({
    where: { id: draft.id, status: "pending" },
    data: { status: "confirmed", resolvedAt: now },
  });
  if (claimed.count === 0) {
    const latest = await prisma.taskDraft.findUnique({ where: { id: draft.id } });
    return {
      ok: true as const,
      alreadyProcessed: true,
      status: latest?.status ?? "confirmed",
      taskId: latest?.confirmedTaskId ?? null,
      message: "Уже обработано",
    };
  }

  const task = await prisma.crmTask.create({
    data: {
      workspaceId: draft.workspaceId,
      title: draft.title,
      dueAt: draft.dueAt,
      assignedToId,
    },
  });

  await prisma.taskDraft.update({
    where: { id: draft.id },
    data: {
      confirmedTaskId: task.id,
      ...(assignedToId !== draft.assigneeUserId ? { assigneeUserId: assignedToId } : {}),
    },
  });

  await enqueueTaskCalendarSyncIfEnabled(draft.workspaceId, task, false);

  return {
    ok: true as const,
    alreadyProcessed: false,
    task,
    message: "Задача создана ✅",
  };
}

export async function cancelTaskDraft(params: {
  draftId: string;
  workspaceId?: string;
  now?: Date;
}) {
  const now = params.now ?? new Date();
  const draft = await prisma.taskDraft.findUnique({ where: { id: params.draftId } });
  if (!draft || (params.workspaceId && draft.workspaceId !== params.workspaceId)) {
    return { ok: false as const, status: 404, message: "Черновик не найден" };
  }
  const res = await prisma.taskDraft.updateMany({
    where: { id: draft.id, status: "pending" },
    data: { status: "cancelled", resolvedAt: now },
  });
  return {
    ok: true as const,
    alreadyProcessed: res.count === 0,
    message: res.count === 0 ? "Уже обработано" : "Черновик отменён",
  };
}

export async function handleTelegramTaskCallback(params: {
  workspaceId: string;
  callbackQueryId: string;
  data: string;
  config: TelegramTrackerConfig;
}) {
  const parts = params.data.split(":");
  const action = parts[0];
  let answerText = "Неизвестное действие";

  if (action === "task_confirm" && parts[1]) {
    const res = await confirmTaskDraft({
      draftId: parts[1],
      workspaceId: params.workspaceId,
    });
    answerText = res.message;
  } else if (action === "task_cancel" && parts[1]) {
    const res = await cancelTaskDraft({
      draftId: parts[1],
      workspaceId: params.workspaceId,
    });
    answerText = res.message;
  } else if (action === "task_done" && parts[1]) {
    const task = await prisma.crmTask.findUnique({ where: { id: parts[1] } });
    if (!task || task.workspaceId !== params.workspaceId) {
      answerText = "Задача не найдена";
    } else if (task.completed) {
      answerText = "Уже выполнена";
    } else {
      const updated = await prisma.crmTask.update({
        where: { id: task.id },
        data: { completed: true },
      });
      await enqueueTaskCalendarSyncIfEnabled(params.workspaceId, updated, false);
      answerText = "Отмечено выполненной ✅";
    }
  } else if (action === "task_snooze" && parts[1]) {
    const task = await prisma.crmTask.findUnique({ where: { id: parts[1] } });
    if (!task || task.workspaceId !== params.workspaceId) {
      answerText = "Задача не найдена";
    } else {
      const baseMs = Math.max(Date.now(), task.dueAt?.getTime() ?? Date.now());
      const nextDue = new Date(baseMs + 24 * 3600_000);
      const updated = await prisma.crmTask.update({
        where: { id: task.id },
        data: { dueAt: nextDue, lastReminderSentAt: null },
      });
      await enqueueTaskCalendarSyncIfEnabled(params.workspaceId, updated, false);
      answerText = "Перенесено на +24ч ⏰";
    }
  }

  if (params.config.botToken && params.callbackQueryId) {
    await callTelegramBotApi(params.config.botToken, "answerCallbackQuery", {
      callback_query_id: params.callbackQueryId,
      text: answerText,
    });
  }

  return { ok: true, answerText };
}

/**
 * Проходит по задачам с наступившим сроком (dueAt <= now), шлёт пинги (с учётом cooldown)
 * и эскалации руководителю (с учётом escalationSentAt).
 */
export async function runTaskRemindersAndEscalations(opts?: {
  workspaceId?: string;
  now?: Date;
}) {
  const now = opts?.now ?? new Date();
  const workspaceIds = opts?.workspaceId
    ? [opts.workspaceId]
    : (await listKnownWorkspaces()).map((w) => w.workspaceId);

  let remindersSent = 0;
  let escalationsSent = 0;
  const errors: Array<{ workspaceId: string; taskId?: string; error: string }> = [];

  for (const wsId of workspaceIds) {
    const cfg = await getTelegramTrackerConfig(wsId);
    if (!cfg.enabled || !cfg.botToken || (!cfg.chatId && !cfg.managerChatId)) {
      continue;
    }

    const dueTasks = await prisma.crmTask.findMany({
      where: {
        workspaceId: wsId,
        completed: false,
        dueAt: { lte: now },
      },
      orderBy: { dueAt: "asc" },
      take: 50,
    });

    const cooldownMs = cfg.reminderCooldownHours * 3600_000;

    for (const task of dueTasks) {
      const canRemind =
        cfg.chatId &&
        (!task.lastReminderSentAt ||
          now.getTime() - task.lastReminderSentAt.getTime() >= cooldownMs);

      if (canRemind) {
        const res = await callTelegramBotApi(cfg.botToken, "sendMessage", {
          chat_id: cfg.chatId,
          text: `⏰ Напоминание по задаче: ${task.title}\nСделано?`,
          reply_markup: {
            inline_keyboard: [
              [
                { text: "✅ Сделано", callback_data: `task_done:${task.id}` },
                { text: "⏰ +24ч", callback_data: `task_snooze:${task.id}:24h` },
              ],
            ],
          },
        });
        if (res.ok) {
          await prisma.crmTask.update({
            where: { id: task.id },
            data: { lastReminderSentAt: now },
          });
          remindersSent += 1;
        } else {
          errors.push({ workspaceId: wsId, taskId: task.id, error: res.error || "send failed" });
        }
      }

      const canEscalate =
        cfg.managerChatId &&
        !task.escalationSentAt &&
        task.dueAt &&
        now.getTime() - task.dueAt.getTime() >= 60 * 60 * 1000;

      if (canEscalate) {
        const res = await callTelegramBotApi(cfg.botToken, "sendMessage", {
          chat_id: cfg.managerChatId,
          text: `🚨 Просрочена задача: ${task.title}\nДедлайн: ${task.dueAt!.toLocaleString("ru-RU")}`,
        });
        if (res.ok) {
          await prisma.crmTask.update({
            where: { id: task.id },
            data: { escalationSentAt: now },
          });
          escalationsSent += 1;
        } else {
          errors.push({ workspaceId: wsId, taskId: task.id, error: res.error || "escalation failed" });
        }
      }
    }
  }

  return {
    workspacesChecked: workspaceIds.length,
    remindersSent,
    escalationsSent,
    errors,
  };
}

/**
 * Отправляет сводку планёрки (StandupDigest) в Telegram, если включён telegram_task_tracker.
 */
export async function deliverStandupDigestToTelegram(params: {
  workspaceId: string;
  summaryText: string;
}): Promise<{ attempted: boolean; sent: boolean; error?: string }> {
  const cfg = await getTelegramTrackerConfig(params.workspaceId);
  const targetChatId = cfg.managerChatId || cfg.chatId;
  if (!cfg.enabled || !cfg.botToken || !targetChatId) {
    return { attempted: false, sent: false };
  }

  const res = await callTelegramBotApi(cfg.botToken, "sendMessage", {
    chat_id: targetChatId,
    text: `📊 ${params.summaryText}`,
  });

  if (!res.ok) {
    return { attempted: true, sent: false, error: res.error };
  }
  return { attempted: true, sent: true };
}
