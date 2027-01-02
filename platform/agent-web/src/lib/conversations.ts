import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  clearAgentConversationMemory,
  setAssistantDelivery,
} from "@/lib/agent-client";
import { sendInstagramTextMessage } from "@/lib/instagram";
import { sendWhatsAppTextMessage } from "@/lib/whatsapp";
import { hydrateMetaChannelCreds } from "@/lib/meta-channel-creds";
import { getTelegramBotToken } from "@/lib/telegram-channel";
import {
  parseThreadsPlatformMeta,
  sendThreadsTextReply,
} from "@/lib/threads";
import { parseWazzupPlatformMeta, sendWazzupTextMessage } from "@/lib/wazzup";
import { AMO_READONLY_ERROR, isAmoReadonlyConversation } from "@/lib/amo-readonly";
import { BITRIX_READONLY_ERROR, isBitrixReadonlyConversation } from "@/lib/bitrix24";

export type AgentChannel =
  | "telegram"
  | "instagram"
  | "whatsapp"
  | "wazzup"
  | "threads"
  | "test"
  | "amocrm"
  | "bitrix24";
export type AgentConversationMode = "AGENT" | "HUMAN";

const CHANNELS = new Set<string>([
  "telegram",
  "instagram",
  "whatsapp",
  "wazzup",
  "threads",
  "test",
  "amocrm",
]);

export function isAgentChannel(value: unknown): value is AgentChannel {
  return typeof value === "string" && CHANNELS.has(value);
}

/** Resolve effective mode; expire timed HUMAN handoffs in place. */
export async function resolveConversationMode(row: {
  id: string;
  mode: AgentConversationMode;
  humanUntil?: Date | null;
}): Promise<{ mode: AgentConversationMode; humanUntil: Date | null }> {
  if (row.mode !== "HUMAN") {
    return { mode: "AGENT", humanUntil: null };
  }
  if (row.humanUntil && row.humanUntil.getTime() <= Date.now()) {
    await prisma.agentConversation
      .update({
        where: { id: row.id },
        data: { mode: "AGENT", humanUntil: null },
      })
      .catch((error) =>
        console.error("[conversations] failed to expire HUMAN handoff", row.id, error)
      );
    return { mode: "AGENT", humanUntil: null };
  }
  return { mode: "HUMAN", humanUntil: row.humanUntil ?? null };
}

/**
 * True when operator owns the thread (for post-agent send guards).
 * On DB errors returns true (fail-closed: do not send AI reply).
 */
export async function isExternalUserInHumanMode(
  channel: AgentChannel,
  externalUserId: string
): Promise<boolean> {
  try {
    const row = await prisma.agentConversation.findUnique({
      where: {
        channel_externalUserId: { channel, externalUserId },
      },
      select: { id: true, mode: true, humanUntil: true },
    });
    if (!row) return false;
    const resolved = await resolveConversationMode(row);
    return resolved.mode === "HUMAN";
  } catch (error) {
    console.error(
      "[conversations] mode check failed — treating as HUMAN (fail-closed)",
      channel,
      externalUserId,
      error
    );
    return true;
  }
}

export async function listConversations(params: {
  workspaceId: string;
  q?: string;
  take?: number;
  source?: string;
  managerId?: number;
  waiting?: boolean;
  problems?: boolean;
  mode?: "AGENT" | "HUMAN";
  channel?: string;
}) {
  const take = Math.min(Math.max(params.take ?? 80, 1), 200);
  const q = params.q?.trim();
  const amoEnabled = (process.env.AMO_ENABLED || "").trim().toLowerCase() === "true";
  const source = params.source?.trim() || "all";
  const allowedChannelFilters = new Set(["instagram", "whatsapp", "telegram", "wazzup", "threads"]);
  const channelFilter = params.channel?.trim().toLowerCase() || "";

  const where: Prisma.AgentConversationWhereInput = { workspaceId: params.workspaceId };
  const andConditions: Prisma.AgentConversationWhereInput[] = [];

  if (channelFilter && allowedChannelFilters.has(channelFilter)) {
    where.channel = channelFilter as AgentChannel;
  } else if (!amoEnabled) {
    where.channel = { not: "amocrm" };
  } else if (source === "amocrm") {
    where.channel = "amocrm";
  } else if (source === "other") {
    where.channel = { not: "amocrm" };
  }
  if (params.managerId && Number.isFinite(params.managerId)) {
    const leads = await prisma.amoLead.findMany({
      where: { responsibleUserId: params.managerId },
      select: { amoLeadId: true },
    });
    where.amoLeadId = { in: leads.map((l) => l.amoLeadId) };
  }
  if (q) {
    andConditions.push({
      OR: [
        { externalUserId: { contains: q } },
        { displayName: { contains: q, mode: "insensitive" } },
        { preview: { contains: q, mode: "insensitive" } },
      ],
    });
  }
  if (params.mode === "HUMAN") {
    const now = new Date();
    andConditions.push({
      mode: "HUMAN",
      OR: [{ humanUntil: null }, { humanUntil: { gt: now } }],
    });
  } else if (params.mode === "AGENT") {
    const now = new Date();
    andConditions.push({
      OR: [{ mode: "AGENT" }, { mode: "HUMAN", humanUntil: { lte: now } }],
    });
  }
  if (andConditions.length > 0) {
    where.AND = andConditions;
  }
  if (params.waiting) {
    where.lastMessageDirection = "CLIENT";
  }
  if (params.problems) {
    const flagged = await prisma.dialogEvaluation.findMany({
      where: {
        status: "OK",
        OR: [{ totalScore: { lte: 4 } }, { flags: { isEmpty: false } }],
      },
      select: { conversationId: true },
    });
    where.id = { in: [...new Set(flagged.map((row) => row.conversationId))] };
  }

  const rows = await prisma.agentConversation.findMany({
    where,
    orderBy: params.waiting
      ? [{ lastClientMessageAt: "asc" }, { lastMessageAt: "asc" }]
      : { lastMessageAt: "desc" },
    take,
    select: {
      id: true,
      channel: true,
      externalUserId: true,
      displayName: true,
      preview: true,
      mode: true,
      humanUntil: true,
      lastMessageAt: true,
      lastMessageDirection: true,
      lastClientMessageAt: true,
      updatedAt: true,
      readOnly: true,
      amoTalkId: true,
      amoLeadId: true,
      amoContactId: true,
      platformMeta: true,
    },
  });

  const now = Date.now();
  const latestEvals = rows.length
    ? await prisma.dialogEvaluation.findMany({
        where: { conversationId: { in: rows.map((row) => row.id) }, status: "OK" },
        orderBy: { date: "desc" },
        select: { conversationId: true, totalScore: true, flags: true, date: true },
      })
    : [];
  const evalByConv = new Map<string, (typeof latestEvals)[number]>();
  for (const item of latestEvals) {
    if (!evalByConv.has(item.conversationId)) evalByConv.set(item.conversationId, item);
  }
  return Promise.all(
    rows.map(async (row) => {
      const resolved = await resolveConversationMode(row);
      const waitingForReply = row.lastMessageDirection === "CLIENT";
      const waitFrom = row.lastClientMessageAt || row.lastMessageAt;
      const waitingMinutes = waitingForReply
        ? Math.max(0, Math.floor((now - waitFrom.getTime()) / 60_000))
        : null;
      const origin =
        row.platformMeta &&
        typeof row.platformMeta === "object" &&
        !Array.isArray(row.platformMeta) &&
        typeof (row.platformMeta as { origin?: unknown }).origin === "string"
          ? String((row.platformMeta as { origin: string }).origin)
          : null;
      const evaluation = evalByConv.get(row.id);
      return {
        ...row,
        mode: resolved.mode,
        humanUntil: resolved.humanUntil,
        origin,
        waitingMinutes,
        lastEvalScore: evaluation?.totalScore ?? null,
        lastEvalFlags: evaluation?.flags ?? [],
      };
    })
  );
}

function messageRoleRank(role: string): number {
  if (role === "user") return 0;
  if (role === "assistant") return 1;
  if (role === "operator") return 2;
  return 3;
}

function messageDeliveryStatus(meta: unknown): string | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const status = (meta as Record<string, unknown>).deliveryStatus;
  return typeof status === "string" ? status : null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function setAssistantDeliveryWithRetry(
  messageId: string,
  action: "confirm" | "abandon"
): Promise<boolean> {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const ok = await setAssistantDelivery({ messageId, action });
    if (ok) return true;
    if (attempt < 5) await sleep(500 * attempt);
  }
  console.error("[conversations] assistant-delivery failed after retries", action, messageId);
  return false;
}

/**
 * Last resort when agent confirm API is down after a successful channel send:
 * mark pending→sent in DB and best-effort clear Redis so the next turn rehydrates.
 */
async function confirmAssistantDeliveryLocalFallback(messageId: string): Promise<boolean> {
  const row = await prisma.agentMessage.findUnique({
    where: { id: messageId },
    select: {
      id: true,
      role: true,
      content: true,
      meta: true,
      conversationId: true,
      conversation: { select: { channel: true, externalUserId: true } },
    },
  });
  if (!row || row.role !== "assistant") return false;
  if (messageDeliveryStatus(row.meta) !== "pending") return false;

  const prev: Record<string, unknown> =
    row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
      ? { ...(row.meta as Record<string, unknown>) }
      : {};
  prev.deliveryStatus = "sent";
  prev.confirmFallback = true;
  await prisma.$transaction([
    prisma.agentMessage.update({
      where: { id: row.id },
      data: { meta: prev as Prisma.InputJsonValue },
    }),
    prisma.agentConversation.update({
      where: { id: row.conversationId },
      data: {
        preview: row.content.slice(0, 500),
        lastMessageAt: new Date(),
        lastMessageDirection: "BOT",
      },
    }),
  ]);

  const channel = row.conversation.channel;
  if (isAgentChannel(channel)) {
    await clearAgentConversationMemory({
      userId: row.conversation.externalUserId,
      channel,
    });
  }
  return true;
}

/**
 * Confirm channel delivery via agent (DB pending→sent + append assistant to Redis).
 * Falls back to local DB mark + memory clear if agent is unreachable after send.
 */
export async function confirmAssistantDelivery(assistantMessageId: string | undefined | null) {
  const id = typeof assistantMessageId === "string" ? assistantMessageId.trim() : "";
  if (!id) return;
  if (await setAssistantDeliveryWithRetry(id, "confirm")) return;
  try {
    const ok = await confirmAssistantDeliveryLocalFallback(id);
    if (ok) {
      console.warn("[conversations] confirm used local fallback after agent failure", id);
      return;
    }
  } catch (error) {
    console.error("[conversations] confirm local fallback failed", id, error);
  }
}

/**
 * Drop undelivered assistant draft via agent (delete pending + clear Redis/RAM).
 * Local delete fallback if agent is down (inbox must not keep ghost pending).
 */
export async function abandonAssistantDelivery(assistantMessageId: string | undefined | null) {
  const id = typeof assistantMessageId === "string" ? assistantMessageId.trim() : "";
  if (!id) return;
  if (await setAssistantDeliveryWithRetry(id, "abandon")) return;
  try {
    const row = await prisma.agentMessage.findUnique({
      where: { id },
      select: {
        id: true,
        role: true,
        meta: true,
        conversation: { select: { channel: true, externalUserId: true } },
      },
    });
    if (!row || row.role !== "assistant") return;
    if (messageDeliveryStatus(row.meta) !== "pending") return;
    await prisma.agentMessage.delete({ where: { id: row.id } });
    const channel = row.conversation.channel;
    if (isAgentChannel(channel)) {
      await clearAgentConversationMemory({
        userId: row.conversation.externalUserId,
        channel,
      });
    }
    console.warn("[conversations] abandon used local fallback after agent failure", id);
  } catch (error) {
    console.error("[conversations] abandon local fallback failed", id, error);
  }
}

export async function getConversationWithMessages(
  id: string,
  workspaceId: string,
  options?: { limit?: number; before?: string | null }
) {
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
  const conversation = await prisma.agentConversation.findFirst({
    where: { id, workspaceId },
  });
  if (!conversation) return null;

  let beforeAt: Date | null = null;
  let beforeId: string | null = null;
  if (options?.before) {
    const cursor = await prisma.agentMessage.findFirst({
      where: { id: options.before, conversationId: id },
      select: { id: true, createdAt: true, sentAt: true },
    });
    if (cursor) {
      beforeAt = cursor.sentAt || cursor.createdAt;
      beforeId = cursor.id;
    }
  }

  const page = await prisma.agentMessage.findMany({
    where: {
      conversationId: id,
      ...(beforeAt && beforeId
        ? {
            OR: [
              { createdAt: { lt: beforeAt } },
              { createdAt: beforeAt, id: { lt: beforeId } },
            ],
          }
        : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const hasMoreOlder = page.length > limit;
  let messages = page.slice(0, limit).reverse();

  if (conversation.channel === "amocrm" || conversation.readOnly) {
    const lead =
      conversation.amoLeadId != null
        ? await prisma.amoLead.findUnique({ where: { amoLeadId: conversation.amoLeadId } })
        : null;
    const pipeline =
      lead?.pipelineId != null
        ? await prisma.amoPipeline.findUnique({ where: { amoPipelineId: lead.pipelineId } })
        : null;
    const manager =
      lead?.responsibleUserId != null
        ? await prisma.amoUser.findUnique({ where: { amoUserId: lead.responsibleUserId } })
        : null;
    const statuses = Array.isArray(pipeline?.statuses) ? pipeline?.statuses : [];
    const status = statuses.find((row) => {
      if (!row || typeof row !== "object") return false;
      return Number((row as { id?: unknown }).id) === lead?.statusId;
    }) as { name?: string } | undefined;
    const amoBase = (process.env.AMO_BASE_URL || "").replace(/\/$/, "");
    Object.assign(conversation, {
      amoLeadName: lead?.name ?? null,
      amoPipelineName: pipeline?.name ?? null,
      amoStatusName: status?.name ?? null,
      amoManagerName: manager?.name ?? null,
      amoLeadUrl:
        amoBase && conversation.amoLeadId
          ? `${amoBase}/leads/detail/${conversation.amoLeadId}`
          : null,
      amoTimezone: process.env.AMO_TIMEZONE || "Asia/Almaty",
    });
  }

  const resolved = await resolveConversationMode(conversation);
  conversation.mode = resolved.mode;
  conversation.humanUntil = resolved.humanUntil;

  const evaluations =
    conversation.channel === "amocrm"
      ? await prisma.dialogEvaluation.findMany({
          where: { conversationId: id },
          orderBy: { date: "desc" },
        })
      : [];

  // Hide / sweep undelivered AI drafts so inbox never shows ghost replies.
  const pendingIds = messages
    .filter(
      (m) => m.role === "assistant" && messageDeliveryStatus(m.meta) === "pending"
    )
    .map((m) => m.id);
  if (pendingIds.length) {
    const staleBefore = Date.now() - 10 * 60_000;
    const staleIds = messages
      .filter(
        (m) =>
          pendingIds.includes(m.id) && m.createdAt.getTime() < staleBefore
      )
      .map((m) => m.id);
    if (staleIds.length) {
      await prisma.agentMessage
        .deleteMany({ where: { id: { in: staleIds } } })
        .catch((error) =>
          console.error("[conversations] failed to sweep stale pending assistants", error)
        );
    }
    messages = messages.filter(
      (m) => messageDeliveryStatus(m.meta) !== "pending"
    );
  }

  // Same createdAt (legacy turns) used to flip user/assistant order by UUID.
  messages.sort((a, b) => {
    const aTime = (a.sentAt || a.createdAt).getTime();
    const bTime = (b.sentAt || b.createdAt).getTime();
    const t = aTime - bTime;
    if (t !== 0) return t;
    const r = messageRoleRank(a.role) - messageRoleRank(b.role);
    if (r !== 0) return r;
    return a.id.localeCompare(b.id);
  });

  return { ...conversation, messages, hasMoreOlder, evaluations };
}

export async function getConversationAvatarSource(id: string, workspaceId: string) {
  return prisma.agentConversation.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      channel: true,
      externalUserId: true,
      platformUserId: true,
      platformMeta: true,
      lastMessageAt: true,
    },
  });
}

export async function setConversationMode(
  id: string,
  mode: AgentConversationMode,
  options?: { humanForSec?: number | null }
) {
  let humanUntil: Date | null = null;
  if (mode === "HUMAN") {
    const sec = options?.humanForSec;
    if (typeof sec === "number" && Number.isFinite(sec) && sec > 0) {
      humanUntil = new Date(Date.now() + Math.round(sec) * 1000);
    }
  }
  const existing = await prisma.agentConversation.findUnique({
    where: { id },
    select: { channel: true, readOnly: true },
  });
  if (isAmoReadonlyConversation(existing)) {
    throw Object.assign(new Error(AMO_READONLY_ERROR), { status: 409 });
  }
  if (isBitrixReadonlyConversation(existing)) {
    throw Object.assign(new Error(BITRIX_READONLY_ERROR), { status: 409 });
  }
  return prisma.agentConversation.update({
    where: { id },
    data: { mode, humanUntil },
    select: {
      id: true,
      mode: true,
      humanUntil: true,
      channel: true,
      externalUserId: true,
    },
  });
}

async function clearMemoriesInBatches(
  rows: Array<{ channel: AgentChannel; externalUserId: string }>
): Promise<void> {
  const BATCH_SIZE = 10;
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    await Promise.allSettled(
      batch.map((row) =>
        clearAgentConversationMemory({
          userId: row.externalUserId,
          channel: row.channel,
        })
      )
    );
  }
}

/** Переводит все редактируемые диалоги в режиме оператора обратно на AI-менеджера. */
export async function enableAiForAllConversations(
  workspaceId: string
): Promise<{ updated: number }> {
  const rows = await prisma.agentConversation.findMany({
    where: {
      workspaceId,
      mode: "HUMAN",
      readOnly: false,
      channel: { notIn: ["test", "amocrm", "bitrix24"] },
    },
    select: { id: true, channel: true, externalUserId: true },
  });
  if (rows.length === 0) {
    return { updated: 0 };
  }
  const res = await prisma.agentConversation.updateMany({
    where: {
      id: { in: rows.map((r) => r.id) },
      workspaceId,
    },
    data: { mode: "AGENT", humanUntil: null },
  });
  await clearMemoriesInBatches(rows);
  return { updated: res.count };
}

/** Удаляет все нетестовые диалоги рабочего пространства (сделки сохраняются с conversationId = null). */
export async function deleteAllConversations(
  workspaceId: string
): Promise<{ deleted: number }> {
  const rows = await prisma.agentConversation.findMany({
    where: {
      workspaceId,
      channel: { not: "test" },
    },
    select: { id: true, channel: true, externalUserId: true },
  });
  if (rows.length === 0) {
    return { deleted: 0 };
  }
  const res = await prisma.agentConversation.deleteMany({
    where: {
      workspaceId,
      channel: { not: "test" },
    },
  });
  await clearMemoriesInBatches(rows);
  return { deleted: res.count };
}

export async function createTestConversation() {
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-15);
  const externalUserId = `9${suffix}`.slice(0, 20);
  return prisma.agentConversation.create({
    data: {
      channel: "test",
      externalUserId,
      platformUserId: externalUserId,
      displayName: "Тест-чат",
      preview: "Новый тестовый диалог",
      mode: "AGENT",
      lastMessageAt: new Date(),
    },
  });
}

async function sendTelegramText(params: {
  chatId: string;
  text: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const token = getTelegramBotToken();
  if (!token) {
    return { ok: false, error: "CLIENT_BOT_TOKEN не настроен" };
  }
  const text = params.text.trim().slice(0, 4096);
  if (!text) return { ok: false, error: "Пустое сообщение" };

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: params.chatId,
        text,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || `Telegram HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Telegram send failed",
    };
  }
}

export function recipientForSend(conversation: {
  channel: AgentChannel;
  externalUserId: string;
  platformUserId: string | null;
}): string | null {
  if (conversation.platformUserId?.trim()) {
    return conversation.platformUserId.trim();
  }
  if (conversation.channel === "telegram" || conversation.channel === "test") {
    return conversation.externalUserId;
  }
  if (conversation.channel === "whatsapp" && conversation.externalUserId.startsWith("6")) {
    return conversation.externalUserId.slice(1);
  }
  return null;
}

export type OperatorAttachment = {
  name: string;
  mimeType: string;
  dataBase64: string;
  kind: "image" | "file";
};

async function sendTelegramMedia(params: {
  chatId: string;
  attachment: OperatorAttachment;
  caption?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const token = getTelegramBotToken();
  if (!token) return { ok: false, error: "CLIENT_BOT_TOKEN не настроен" };

  try {
    const bytes = Buffer.from(params.attachment.dataBase64, "base64");
    if (!bytes.length || bytes.length > 5_000_000) {
      return { ok: false, error: "Некорректное вложение" };
    }
    const form = new FormData();
    form.set("chat_id", params.chatId);
    const blob = new Blob([bytes], { type: params.attachment.mimeType });
    const isImage = params.attachment.kind === "image";
    form.set(isImage ? "photo" : "document", blob, params.attachment.name);
    if (params.caption?.trim()) {
      form.set("caption", params.caption.trim().slice(0, 1024));
    }
    const endpoint = isImage ? "sendPhoto" : "sendDocument";
    const res = await fetch(`https://api.telegram.org/bot${token}/${endpoint}`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description || `Telegram HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Telegram media send failed",
    };
  }
}

export async function sendOperatorReply(params: {
  conversationId: string;
  text: string;
  attachments?: OperatorAttachment[];
  /** Seconds of HUMAN handoff; null/0/omit = until manual return. */
  humanForSec?: number | null;
}) {
  const text = params.text.trim();
  const attachments = (params.attachments || []).slice(0, 20);
  if ((!text || text.length > 4000) && attachments.length === 0) {
    return { ok: false as const, error: "Некорректное сообщение" };
  }
  if (text.length > 4000) {
    return { ok: false as const, error: "Некорректное сообщение" };
  }

  const conversation = await prisma.agentConversation.findUnique({
    where: { id: params.conversationId },
  });
  if (!conversation) {
    return { ok: false as const, error: "Диалог не найден" };
  }
  if (isAmoReadonlyConversation(conversation)) {
    return { ok: false as const, error: AMO_READONLY_ERROR, status: 409 as const };
  }
  if (isBitrixReadonlyConversation(conversation)) {
    return { ok: false as const, error: BITRIX_READONLY_ERROR, status: 409 as const };
  }

  if (attachments.length > 0 && conversation.channel !== "telegram") {
    return {
      ok: false as const,
      error: "Вложения оператора пока поддерживаются только в Telegram",
    };
  }

  // crmMessageId for Wazzup idempotency (generated when sending).
  const outboundCrmMessageId =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `op-${Date.now()}`;

  const recipient = recipientForSend(conversation);

  // Validate send preconditions BEFORE claiming HUMAN (so a bad request
  // does not permanently mute the AI without an operator message).
  if (conversation.channel !== "test") {
    if (!recipient) {
      return {
        ok: false as const,
        error: "Нет platformUserId для отправки в канал",
      };
    }
    if (
      (conversation.channel === "instagram" ||
        conversation.channel === "whatsapp" ||
        conversation.channel === "wazzup" ||
        conversation.channel === "threads") &&
      !text
    ) {
      return { ok: false as const, error: "Нужен текст сообщения" };
    }
    if (conversation.channel === "wazzup") {
      const meta = parseWazzupPlatformMeta(conversation.platformMeta);
      if (!meta) {
        return {
          ok: false as const,
          error: "Нет данных Wazzup (chatType/channelId) для отправки",
        };
      }
    }
    if (conversation.channel === "threads") {
      const meta = parseThreadsPlatformMeta(conversation.platformMeta);
      if (!meta?.lastReplyId) {
        return {
          ok: false as const,
          error: "Нет lastReplyId Threads для ответа (дождись входящего reply)",
        };
      }
    }
  }

  const now = new Date();
  const sec = params.humanForSec;
  const humanUntil =
    typeof sec === "number" && Number.isFinite(sec) && sec > 0
      ? new Date(now.getTime() + Math.round(sec) * 1000)
      : null;

  // Claim HUMAN before outbound so a concurrent inbound cannot finish an LLM reply.
  await prisma.agentConversation.update({
    where: { id: conversation.id },
    data: { mode: "HUMAN", humanUntil },
  });
  try {
    await clearAgentConversationMemory({
      userId: conversation.externalUserId,
      channel: conversation.channel as AgentChannel,
    });
  } catch (memoryError) {
    console.error("[agent-web/conversations] clear-memory after HUMAN claim failed", memoryError);
  }

  let sendResult: { ok: true; messageId?: string } | { ok: false; error: string } = {
    ok: true,
  };

  if (conversation.channel !== "test") {
    if (conversation.channel === "telegram") {
      await hydrateMetaChannelCreds();
      if (attachments.length > 0) {
        for (let i = 0; i < attachments.length; i++) {
          sendResult = await sendTelegramMedia({
            chatId: recipient!,
            attachment: attachments[i],
            caption: i === 0 ? text || undefined : undefined,
          });
          if (!sendResult.ok) break;
        }
      } else {
        sendResult = await sendTelegramText({ chatId: recipient!, text });
      }
    } else if (conversation.channel === "instagram") {
      await hydrateMetaChannelCreds();
      // Instagram API only allows RESPONSE/UPDATE/MESSAGE_TAG/UTILITY (not Messenger HUMAN_AGENT).
      sendResult = await sendInstagramTextMessage({
        recipientId: recipient!,
        text,
        messagingType: "RESPONSE",
      });
    } else if (conversation.channel === "whatsapp") {
      await hydrateMetaChannelCreds();
      sendResult = await sendWhatsAppTextMessage({ to: recipient!, text });
    } else if (conversation.channel === "wazzup") {
      const meta = parseWazzupPlatformMeta(conversation.platformMeta)!;
      sendResult = await sendWazzupTextMessage({
        channelId: meta.channelId,
        chatType: meta.chatType,
        chatId: recipient!,
        text,
        crmMessageId: outboundCrmMessageId,
      });
    } else if (conversation.channel === "threads") {
      const meta = parseThreadsPlatformMeta(conversation.platformMeta)!;
      await hydrateMetaChannelCreds();
      sendResult = await sendThreadsTextReply({
        replyToId: meta.lastReplyId!,
        text,
      });
    }
    if (!sendResult.ok) {
      // Keep HUMAN — operator intended takeover; only the channel send failed.
      return { ok: false as const, error: sendResult.error };
    }
  }

  const attachmentNote =
    attachments.length > 0
      ? attachments.map((a) => `[${a.kind === "image" ? "фото" : "файл"}: ${a.name}]`).join(" ")
      : "";
  const content = [text, attachmentNote].filter(Boolean).join("\n").trim() || attachmentNote;
  const outboundIgMid =
    sendResult.ok && typeof sendResult.messageId === "string"
      ? sendResult.messageId.trim()
      : "";
  const message = await prisma.agentMessage.create({
    data: {
      conversationId: conversation.id,
      role: "operator",
      content,
      meta:
        attachments.length || outboundIgMid
          ? {
              ...(attachments.length
                ? {
                    attachments: attachments.map((a) => ({
                      name: a.name,
                      kind: a.kind,
                      mimeType: a.mimeType,
                    })),
                  }
                : {}),
              ...(outboundIgMid ? { igMid: outboundIgMid } : {}),
            }
          : undefined,
    },
  });
  await prisma.agentConversation.update({
    where: { id: conversation.id },
    data: {
      preview: content.slice(0, 500),
      lastMessageAt: now,
      lastMessageDirection: "OPERATOR",
      mode: "HUMAN",
      humanUntil,
    },
  });

  return {
    ok: true as const,
    message,
    mode: "HUMAN" as const,
    humanUntil,
  };
}

/** Persist a test-chat user+assistant pair into an existing test conversation. */
export async function appendTestExchange(params: {
  conversationId: string;
  userContent: string;
  assistantContent: string;
  meta?: Prisma.InputJsonValue;
}) {
  const now = new Date();
  await prisma.$transaction([
    prisma.agentMessage.create({
      data: {
        conversationId: params.conversationId,
        role: "user",
        content: params.userContent,
        meta: params.meta,
        createdAt: now,
      },
    }),
    prisma.agentMessage.create({
      data: {
        conversationId: params.conversationId,
        role: "assistant",
        content: params.assistantContent,
        meta: params.meta,
        createdAt: new Date(now.getTime() + 1),
      },
    }),
    prisma.agentConversation.update({
      where: { id: params.conversationId },
      data: {
        preview: params.assistantContent.slice(0, 500),
        lastMessageAt: now,
        lastMessageDirection: "BOT",
        lastClientMessageAt: now,
      },
    }),
  ]);
}
