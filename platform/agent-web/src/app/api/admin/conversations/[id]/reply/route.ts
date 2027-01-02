import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { sendOperatorReply } from "@/lib/conversations";
import { prisma } from "@/lib/prisma";
import { AMO_READONLY_ERROR, isAmoReadonlyConversation } from "@/lib/amo-readonly";
import { BITRIX_READONLY_ERROR, isBitrixReadonlyConversation } from "@/lib/bitrix24";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Ctx) {
  const auth = await authorizeConsole(request, "write");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  const existing = await prisma.agentConversation.findFirst({
    where: { id, workspaceId: auth.actor.workspaceId },
    select: { channel: true, readOnly: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Диалог не найден" }, { status: 404 });
  }
  if (isAmoReadonlyConversation(existing)) {
    return NextResponse.json({ error: AMO_READONLY_ERROR }, { status: 409 });
  }
  if (isBitrixReadonlyConversation(existing)) {
    return NextResponse.json({ error: BITRIX_READONLY_ERROR }, { status: 409 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const text =
    body && typeof body === "object" && typeof (body as { text?: unknown }).text === "string"
      ? (body as { text: string }).text
      : "";

  const rawAttachments =
    body && typeof body === "object" && Array.isArray((body as { attachments?: unknown }).attachments)
      ? ((body as { attachments: unknown[] }).attachments)
      : [];

  const ALLOWED_HANDOFF_SEC = new Set([30, 60, 300, 900, 1800, 3600]);
  let humanForSec: number | null = null;
  if (body && typeof body === "object" && "humanForSec" in body) {
    const raw = (body as { humanForSec?: unknown }).humanForSec;
    if (raw === null || raw === "forever" || raw === 0 || raw === "0") {
      humanForSec = null;
    } else {
      const n = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(n) || !ALLOWED_HANDOFF_SEC.has(n)) {
        return NextResponse.json(
          { error: "humanForSec: 30, 60, 300, 900, 1800, 3600 или forever" },
          { status: 400 }
        );
      }
      humanForSec = n;
    }
  } else {
    humanForSec = 30; // default temporary handoff
  }

  const attachments = rawAttachments
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const row = item as {
        name?: unknown;
        mimeType?: unknown;
        dataBase64?: unknown;
        kind?: unknown;
      };
      if (
        typeof row.name !== "string" ||
        typeof row.mimeType !== "string" ||
        typeof row.dataBase64 !== "string" ||
        (row.kind !== "image" && row.kind !== "file")
      ) {
        return null;
      }
      return {
        name: row.name.slice(0, 180),
        mimeType: row.mimeType.slice(0, 120),
        dataBase64: row.dataBase64,
        kind: row.kind as "image" | "file",
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .slice(0, 20);

  try {
    const result = await sendOperatorReply({
      conversationId: id,
      text,
      attachments,
      humanForSec,
    });
    if (!result.ok) {
      const status = "status" in result && result.status === 409 ? 409 : 400;
      return NextResponse.json({ error: result.error }, { status });
    }
    return NextResponse.json({
      message: result.message,
      mode: result.mode,
      humanUntil: result.humanUntil ? result.humanUntil.toISOString() : null,
    });
  } catch (error) {
    console.error("[agent-web/conversations/reply]", error);
    return NextResponse.json({ error: "Не удалось отправить" }, { status: 500 });
  }
}
