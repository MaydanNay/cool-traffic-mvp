import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { transcribeAudioForAgent } from "@/lib/agent-client";
import { prisma } from "@/lib/prisma";
import {
  analyzeTeamMessageDeterministic,
  appendTeamSignal,
  DEFAULT_MORNING_POLL_TEXT,
  isAcknowledgementOnly,
} from "@/lib/team-rhythm";
import {
  callTelegramBotApi,
  downloadTelegramVoiceAsBase64,
  getTelegramTrackerConfig,
  handleTelegramTaskCallback,
  ingestTelegramTaskMessage,
  resolveWorkspaceByTelegramChatId,
  shouldParseAsTaskMessage,
} from "@/lib/telegram-task-tracker";

function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function verifyTelegramWebhookSecret(request: Request):
  | { ok: true }
  | { ok: false; status: number; error: string } {
  const expected =
    (process.env.TELEGRAM_TASKS_WEBHOOK_SECRET || "").trim() ||
    (process.env.TELEGRAM_WEBHOOK_SECRET || "").trim();
  if (!expected) {
    return { ok: false, status: 403, error: "TELEGRAM_TASKS_WEBHOOK_SECRET не настроен" };
  }
  const provided = request.headers.get("x-telegram-bot-api-secret-token")?.trim() || "";
  if (!provided) {
    return { ok: false, status: 401, error: "Отсутствует X-Telegram-Bot-Api-Secret-Token" };
  }
  if (!timingSafeEqualString(provided, expected)) {
    return { ok: false, status: 403, error: "Неверный secret token" };
  }
  return { ok: true };
}

function extractAuthorName(message: Record<string, unknown>): string {
  const from = message.from as Record<string, unknown> | undefined;
  if (!from || typeof from !== "object") return "Участник";
  const first = typeof from.first_name === "string" ? from.first_name.trim() : "";
  const last = typeof from.last_name === "string" ? from.last_name.trim() : "";
  const username = typeof from.username === "string" ? from.username.trim() : "";
  const full = [first, last].filter(Boolean).join(" ").trim();
  if (full) return full;
  if (username) return `@${username}`;
  return "Участник";
}

export async function POST(request: Request) {
  const auth = verifyTelegramWebhookSecret(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let update: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }
    update = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  // 1. Обработка inline-кнопок (callback_query)
  const cb = update.callback_query as Record<string, unknown> | undefined;
  if (cb && typeof cb === "object") {
    const msg = cb.message as Record<string, unknown> | undefined;
    const chat = msg?.chat as Record<string, unknown> | undefined;
    const chatId = chat?.id !== undefined ? String(chat.id) : "";
    const data = typeof cb.data === "string" ? cb.data : "";
    const callbackQueryId = typeof cb.id === "string" ? cb.id : "";

    const workspaceId = await resolveWorkspaceByTelegramChatId(chatId);
    if (!workspaceId || !data) {
      return NextResponse.json({ ok: true, ignored: true });
    }
    const cfg = await getTelegramTrackerConfig(workspaceId);
    const res = await handleTelegramTaskCallback({
      workspaceId,
      callbackQueryId,
      data,
      config: cfg,
    });
    return NextResponse.json({ ok: true, callback: res });
  }

  // 2. Обработка входящего сообщения (текст или голосовое, включая Topics)
  const message = (update.message || update.edited_message) as Record<string, unknown> | undefined;
  if (!message || typeof message !== "object") {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const chat = message.chat as Record<string, unknown> | undefined;
  const chatId = chat?.id !== undefined ? String(chat.id) : "";
  const messageId = message.message_id !== undefined ? String(message.message_id) : "";
  const messageThreadId =
    typeof message.message_thread_id === "number" && Number.isFinite(message.message_thread_id)
      ? message.message_thread_id
      : undefined;

  if (!chatId || !messageId) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const workspaceId = await resolveWorkspaceByTelegramChatId(chatId);
  if (!workspaceId) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const cfg = await getTelegramTrackerConfig(workspaceId);
  if (!cfg.enabled) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  let text = typeof message.text === "string" ? message.text : "";
  let isVoice = false;
  if (!text.trim() && message.voice && typeof message.voice === "object" && cfg.botToken) {
    const voice = message.voice as Record<string, unknown>;
    const fileId = typeof voice.file_id === "string" ? voice.file_id : "";
    if (fileId) {
      const b64 = await downloadTelegramVoiceAsBase64(cfg.botToken, fileId);
      if (b64) {
        const tr = await transcribeAudioForAgent({
          dataBase64: b64,
          filename: "team-voice.ogg",
        }).catch(() => ({ ok: false as const, text: "" }));
        if (tr.ok && tr.text.trim()) {
          text = `[голосовое сообщение] ${tr.text.trim()}`;
          isVoice = true;
        }
      }
    }
  }

  if (!text.trim()) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  // Прямое поручение новой задачи (/task, @bot или @username)
  if (shouldParseAsTaskMessage(text, cfg.botUsername) && !isAcknowledgementOnly(text)) {
    const res = await ingestTelegramTaskMessage({
      workspaceId,
      chatId,
      messageId,
      text,
      config: cfg,
      messageThreadId,
    });

    return NextResponse.json({
      ok: true,
      duplicate: res.duplicate,
      draftId: res.draft.id,
      voice: isVoice,
    });
  }

  // Иначе анализируем сообщение на сигналы команды (выполнено/прогресс/проблема/перенос/вопрос)
  const replyTo = message.reply_to_message as Record<string, unknown> | undefined;
  const replyText = typeof replyTo?.text === "string" ? replyTo.text : "";
  const isReplyToMorningPoll = replyText.startsWith(DEFAULT_MORNING_POLL_TEXT.slice(0, 20));

  const openTasks = await prisma.crmTask
    .findMany({
      where: { workspaceId, completed: false },
      select: { id: true, title: true },
      take: 40,
    })
    .catch(() => []);

  const signal = analyzeTeamMessageDeterministic({
    text,
    openTasks,
    isReplyToMorningPoll,
  });

  if (signal.kind === "ignore") {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const authorName = extractAuthorName(message);
  await appendTeamSignal(workspaceId, {
    kind: signal.kind,
    taskId: signal.taskId,
    taskTitle: signal.taskTitle,
    authorName,
    note: signal.note,
    quote: text.slice(0, 500),
    topicId: messageThreadId !== undefined ? String(messageThreadId) : null,
  }).catch(() => {});

  const notifyChatId = cfg.managerChatId || chatId;
  if (cfg.botToken && notifyChatId) {
    if (signal.kind === "done" && signal.taskId) {
      await callTelegramBotApi(cfg.botToken, "sendMessage", {
        chat_id: notifyChatId,
        text: `✅ ${authorName} сообщил о выполнении задачи:\n«${signal.taskTitle}»\nЦитата: «${text.slice(0, 220)}»`,
        reply_markup: {
          inline_keyboard: [
            [{ text: "✅ Закрыть задачу", callback_data: `task_done:${signal.taskId}` }],
          ],
        },
      });
    } else if (signal.kind === "move_due" && signal.taskId) {
      await callTelegramBotApi(cfg.botToken, "sendMessage", {
        chat_id: notifyChatId,
        text: `⏰ ${authorName} просит перенести срок:\n«${signal.taskTitle}»\nЦитата: «${text.slice(0, 220)}»`,
        reply_markup: {
          inline_keyboard: [
            [{ text: "⏰ Перенести +24ч", callback_data: `task_snooze:${signal.taskId}:24h` }],
          ],
        },
      });
    } else if (signal.kind === "problem" && cfg.managerChatId) {
      await callTelegramBotApi(cfg.botToken, "sendMessage", {
        chat_id: cfg.managerChatId,
        text: `🚨 Проблема в рабочем чате от ${authorName}${
          signal.taskTitle ? ` (задача «${signal.taskTitle}»)` : ""
        }:\n«${text.slice(0, 300)}»`,
      });
    }
  }

  return NextResponse.json({
    ok: true,
    signal: signal.kind,
    taskId: signal.taskId,
    voice: isVoice,
  });
}
