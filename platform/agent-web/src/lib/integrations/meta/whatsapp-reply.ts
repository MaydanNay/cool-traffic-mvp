import { prisma } from "@/lib/prisma";

export type ResolvedWhatsAppReplyQuote = {
  mid?: string;
  preview: string;
  role?: string;
};

function previewFromContent(content: string): string {
  return content
    .replace(/\[(?:голосовое|аудио)\]:\s*/gi, "")
    .replace(/\n?\[Вложения:[^\]]*\]\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function platformMidFromMeta(meta: unknown): string | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const mid = (meta as { igMid?: unknown }).igMid;
  return typeof mid === "string" && mid.trim() ? mid.trim() : null;
}

/** Find prior inbox message by WhatsApp wamid for quote + agent context. */
export async function resolveWhatsAppReplyQuote(params: {
  conversationId?: string | null;
  externalUserId: string;
  platformUserId?: string;
  replyToMid?: string;
}): Promise<ResolvedWhatsAppReplyQuote | null> {
  const replyToMid = params.replyToMid?.trim();
  if (!replyToMid) return null;

  let conversationId = params.conversationId || null;
  if (!conversationId) {
    const ids = [params.externalUserId, params.platformUserId].filter(
      (v): v is string => Boolean(v && v.trim())
    );
    const conv = await prisma.agentConversation.findFirst({
      where: {
        channel: "whatsapp",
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
    return { mid: replyToMid, preview: "сообщение в WhatsApp" };
  }

  const recent = await prisma.agentMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: 120,
    select: { content: true, role: true, meta: true },
  });

  for (const row of recent) {
    if (platformMidFromMeta(row.meta) === replyToMid) {
      const preview = previewFromContent(row.content) || "сообщение";
      return {
        mid: replyToMid,
        preview,
        role: row.role,
      };
    }
  }

  return { mid: replyToMid, preview: "сообщение в WhatsApp" };
}
