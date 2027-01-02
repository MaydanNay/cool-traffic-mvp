import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import {
  isInboxAudioMime,
  loadInboxAttachmentMedia,
  readInboxAttachmentMeta,
} from "@/lib/inbox-media";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ id: string; messageId: string; index: string }>;
  }
) {
  const auth = await authorizeConsole(request, "read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id, messageId, index: indexRaw } = await context.params;
  const index = Number.parseInt(indexRaw, 10);
  if (!Number.isFinite(index) || index < 0 || index > 19) {
    return NextResponse.json({ error: "Invalid index" }, { status: 400 });
  }

  const message = await prisma.agentMessage.findFirst({
    where: {
      id: messageId,
      conversationId: id,
      conversation: { workspaceId: auth.actor.workspaceId },
    },
    select: { id: true, meta: true },
  });
  if (!message) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const attachment = readInboxAttachmentMeta(message.meta, index);
  if (!attachment?.sourceRef) {
    return NextResponse.json({ error: "No media" }, { status: 404 });
  }

  const loaded = await loadInboxAttachmentMedia(attachment);
  if (!loaded.ok) {
    return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  }

  const { bytes, contentType, filename } = loaded.media;
  const isAudio = isInboxAudioMime(contentType, filename);
  const isImage = contentType.startsWith("image/");

  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=3600",
      ...(isAudio || isImage
        ? { "Content-Disposition": `inline; filename="${filename}"` }
        : { "Content-Disposition": `attachment; filename="${filename}"` }),
    },
  });
}
