import { readFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { fetchChannelAvatar } from "@/lib/channel-avatars";
import { findConversationForLead } from "@/lib/lead-avatar";
import { prisma } from "@/lib/prisma";

type Ctx = { params: Promise<{ id: string }> };

export const runtime = "nodejs";

async function defaultAvatarResponse() {
  try {
    const filePath = path.join(
      process.cwd(),
      "public",
      "channels",
      "default-avatar.svg"
    );
    const bytes = await readFile(filePath);
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}

export async function GET(request: Request, context: Ctx) {
  const auth = await authorizeCrmFromRequest(
      request,
      new URL(request.url).searchParams.get("workspaceId")
    );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!id) return defaultAvatarResponse();

  try {
    const lead = await prisma.lead.findFirst({
      where: { id, workspaceId: auth.actor.workspaceId },
      select: {
        channel: true,
        platformUserId: true,
        telegramUserId: true,
      },
    });
    if (!lead) return defaultAvatarResponse();

    const conversation = await findConversationForLead(lead, auth.actor.workspaceId);
    if (!conversation) return defaultAvatarResponse();

    const result = await fetchChannelAvatar({
      channel: conversation.channel as
        | "telegram"
        | "instagram"
        | "whatsapp"
        | "wazzup"
        | "threads"
        | "test",
      platformUserId: conversation.platformUserId,
      externalUserId: conversation.externalUserId,
      platformMeta: conversation.platformMeta,
    });

    if (!result.ok) return defaultAvatarResponse();

    return new NextResponse(new Uint8Array(result.bytes), {
      status: 200,
      headers: {
        "Content-Type": result.contentType,
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    console.error("[agent-web/leads/avatar]", error);
    return defaultAvatarResponse();
  }
}
