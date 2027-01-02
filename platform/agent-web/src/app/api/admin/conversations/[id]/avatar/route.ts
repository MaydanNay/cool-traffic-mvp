import { readFile } from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { fetchChannelAvatar } from "@/lib/channel-avatars";
import { getConversationAvatarSource } from "@/lib/conversations";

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
        // Do not long-cache the fallback — otherwise a temporary Graph failure
        // sticks as a blank silhouette in the browser for a day.
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}

export async function GET(request: Request, context: Ctx) {
  const auth = await authorizeConsole(request, "read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!id) return defaultAvatarResponse();

  try {
    const conversation = await getConversationAvatarSource(id, auth.actor.workspaceId);
    if (!conversation) return defaultAvatarResponse();

    const result = await fetchChannelAvatar({
      channel: conversation.channel,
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
    console.error("[agent-web/conversations/avatar]", error);
    return defaultAvatarResponse();
  }
}
