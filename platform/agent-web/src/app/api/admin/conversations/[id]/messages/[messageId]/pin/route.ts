import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { prisma } from "@/lib/prisma";

type Ctx = {
  params: Promise<{ id: string; messageId: string }>;
};

export const runtime = "nodejs";

function asMetaRecord(meta: unknown): Record<string, Prisma.InputJsonValue> {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  const out: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, value] of Object.entries(meta as Record<string, unknown>)) {
    if (value === undefined) continue;
    out[key] = value as Prisma.InputJsonValue;
  }
  return out;
}

function withoutPinKeys(
  meta: Record<string, Prisma.InputJsonValue>
): Record<string, Prisma.InputJsonValue> {
  const next: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (key === "pinned" || key === "pinnedAt") continue;
    next[key] = value;
  }
  return next;
}

/** Pin / unpin a message in an inbox conversation (one pin per chat). */
export async function PATCH(request: Request, context: Ctx) {
  const auth = await authorizeConsole(request, "write");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id, messageId } = await context.params;
  if (!id || !messageId) {
    return NextResponse.json({ error: "id required" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const pinned =
    body && typeof body === "object" && "pinned" in body
      ? (body as { pinned?: unknown }).pinned
      : undefined;
  if (typeof pinned !== "boolean") {
    return NextResponse.json({ error: "pinned must be boolean" }, { status: 400 });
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
    return NextResponse.json({ error: "Сообщение не найдено" }, { status: 404 });
  }

  try {
    if (pinned) {
      const siblings = await prisma.agentMessage.findMany({
        where: { conversationId: id },
        select: { id: true, meta: true },
        take: 500,
      });
      await prisma.$transaction(async (tx) => {
        for (const row of siblings) {
          const meta = asMetaRecord(row.meta);
          if (row.id === messageId) {
            await tx.agentMessage.update({
              where: { id: row.id },
              data: {
                meta: {
                  ...withoutPinKeys(meta),
                  pinned: true,
                  pinnedAt: new Date().toISOString(),
                },
              },
            });
            continue;
          }
          if (meta.pinned === true) {
            const next = withoutPinKeys(meta);
            await tx.agentMessage.update({
              where: { id: row.id },
              data: {
                meta: Object.keys(next).length > 0 ? next : Prisma.DbNull,
              },
            });
          }
        }
      });
    } else {
      const next = withoutPinKeys(asMetaRecord(message.meta));
      await prisma.agentMessage.update({
        where: { id: messageId },
        data: {
          meta: Object.keys(next).length > 0 ? next : Prisma.DbNull,
        },
      });
    }

    const updated = await prisma.agentMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        role: true,
        content: true,
        meta: true,
        createdAt: true,
      },
    });

    return NextResponse.json({ ok: true, message: updated });
  } catch (error) {
    console.error("[agent-web/messages/pin]", error);
    return NextResponse.json({ error: "Не удалось обновить закрепление" }, { status: 500 });
  }
}
