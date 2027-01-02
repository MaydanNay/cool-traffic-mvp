import { prisma } from "@/lib/prisma";

export type ResolvedReplyQuote = {
  mid?: string;
  preview: string;
  role?: string;
  story?: boolean;
};

function previewFromContent(content: string): string {
  return content
    .replace(/\[(?:голосовое|аудио)\]:\s*/gi, "")
    .replace(/\n?\[Вложения:[^\]]*\]\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function igMidFromMeta(meta: unknown): string | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const mid = (meta as { igMid?: unknown }).igMid;
  return typeof mid === "string" && mid.trim() ? mid.trim() : null;
}

/** Find prior inbox message by Instagram mid for quote + agent context. */
export async function resolveInstagramReplyQuote(params: {
  conversationId?: string | null;
  externalUserId: string;
  /** Raw Instagram-scoped id (IGSID), if different from agent externalUserId. */
  platformUserId?: string;
  replyTo?: { mid?: string; storyUrl?: string; storyId?: string };
}): Promise<ResolvedReplyQuote | null> {
  const replyTo = params.replyTo;
  if (!replyTo) return null;

  if (replyTo.storyUrl || replyTo.storyId) {
    return {
      mid: replyTo.mid,
      preview: "Stories",
      story: true,
    };
  }

  if (!replyTo.mid) return null;

  let conversationId = params.conversationId || null;
  if (!conversationId) {
    const ids = [params.externalUserId, params.platformUserId].filter(
      (v): v is string => Boolean(v && v.trim())
    );
    const conv = await prisma.agentConversation.findFirst({
      where: {
        channel: "instagram",
        OR: [
          { externalUserId: { in: ids } },
          { platformUserId: { in: ids } },
        ],
      },
      select: { id: true },
      orderBy: { lastMessageAt: "desc" },
    });
    conversationId = conv?.id || null;
  }
  if (!conversationId) {
    return { mid: replyTo.mid, preview: "сообщение в Instagram" };
  }

  const recent = await prisma.agentMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: 120,
    select: { content: true, role: true, meta: true },
  });

  for (const row of recent) {
    if (igMidFromMeta(row.meta) === replyTo.mid) {
      const preview = previewFromContent(row.content) || "сообщение";
      return {
        mid: replyTo.mid,
        preview,
        role: row.role,
      };
    }
  }

  return { mid: replyTo.mid, preview: "сообщение в Instagram" };
}

/** Attach Instagram Graph message_id to the latest message of a role. */
export async function attachIgMidToLatestMessage(params: {
  conversationId: string;
  role: "assistant" | "operator" | "user";
  igMid: string;
}): Promise<void> {
  const igMid = params.igMid.trim();
  if (!igMid) return;

  const message = await prisma.agentMessage.findFirst({
    where: { conversationId: params.conversationId, role: params.role },
    orderBy: { createdAt: "desc" },
    select: { id: true, meta: true },
  });
  if (!message) return;

  const prev =
    message.meta && typeof message.meta === "object" && !Array.isArray(message.meta)
      ? (message.meta as Record<string, unknown>)
      : {};
  await prisma.agentMessage.update({
    where: { id: message.id },
    data: { meta: { ...prev, igMid } },
  });
}
