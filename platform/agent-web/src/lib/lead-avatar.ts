import { prisma } from "@/lib/prisma";

/** Find the newest AgentConversation matching a CRM lead contact. */
export async function findConversationForLead(
  lead: { channel: string | null; platformUserId: string | null; telegramUserId: string | null },
  workspaceId: string
): Promise<{
  id: string;
  channel: string;
  platformUserId: string | null;
  externalUserId: string;
  platformMeta: unknown;
} | null> {
  const channel = lead.channel?.trim() || null;
  const platformUserId = lead.platformUserId?.trim() || null;
  const telegramUserId = lead.telegramUserId?.trim() || null;

  if (channel && platformUserId) {
    const byPlatform = await prisma.agentConversation.findFirst({
      where: {
        workspaceId,
        channel: channel as "telegram" | "instagram" | "whatsapp" | "wazzup" | "threads" | "test",
        OR: [{ platformUserId }, { externalUserId: platformUserId }],
      },
      orderBy: { lastMessageAt: "desc" },
      select: {
        id: true,
        channel: true,
        platformUserId: true,
        externalUserId: true,
        platformMeta: true,
      },
    });
    if (byPlatform) return byPlatform;
  }

  if (telegramUserId) {
    const byTg = await prisma.agentConversation.findFirst({
      where: {
        workspaceId,
        channel: "telegram",
        OR: [{ platformUserId: telegramUserId }, { externalUserId: telegramUserId }],
      },
      orderBy: { lastMessageAt: "desc" },
      select: {
        id: true,
        channel: true,
        platformUserId: true,
        externalUserId: true,
        platformMeta: true,
      },
    });
    if (byTg) return byTg;
  }

  return null;
}
