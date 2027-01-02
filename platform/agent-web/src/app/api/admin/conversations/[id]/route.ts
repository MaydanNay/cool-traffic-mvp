import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { clearAgentConversationMemory } from "@/lib/agent-client";
import {
  getConversationWithMessages,
  setConversationMode,
  type AgentChannel,
  type AgentConversationMode,
} from "@/lib/conversations";
import { prisma } from "@/lib/prisma";
import { AMO_READONLY_ERROR, isAmoReadonlyConversation } from "@/lib/amo-readonly";
import { BITRIX_READONLY_ERROR, isBitrixReadonlyConversation } from "@/lib/bitrix24";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Ctx) {
  const auth = await authorizeConsole(request, "read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!id) {
    return NextResponse.json({ error: "id required" }, { status: 400 });
  }

  try {
    const url = new URL(request.url);
    const limitRaw = Number(url.searchParams.get("limit") || "100");
    const before = url.searchParams.get("before");
    const conversation = await getConversationWithMessages(id, auth.actor.workspaceId, {
      limit: Number.isFinite(limitRaw) ? limitRaw : 100,
      before,
    });
    if (!conversation) {
      return NextResponse.json({ error: "Диалог не найден" }, { status: 404 });
    }
    return NextResponse.json({ conversation });
  } catch (error) {
    console.error("[agent-web/conversations/id]", error);
    return NextResponse.json({ error: "Не удалось загрузить диалог" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: Ctx) {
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

  const mode =
    body && typeof body === "object" && "mode" in body
      ? (body as { mode?: unknown }).mode
      : undefined;

  if (mode !== "AGENT" && mode !== "HUMAN") {
    return NextResponse.json({ error: "mode must be AGENT or HUMAN" }, { status: 400 });
  }

  const ALLOWED_HANDOFF_SEC = new Set([30, 60, 300, 900, 1800, 3600]);
  let humanForSec: number | null | undefined;
  if (mode === "HUMAN" && body && typeof body === "object" && "humanForSec" in body) {
    const raw = (body as { humanForSec?: unknown }).humanForSec;
    if (raw === null || raw === "forever" || raw === 0 || raw === "0") {
      humanForSec = null; // forever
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
  }

  try {
    const conversation = await setConversationMode(id, mode as AgentConversationMode, {
      humanForSec,
    });
    // Drop stale RAM history so AGENT mode rehydrates from DB (incl. operator turns).
    // Don't fail the mode switch if agent is briefly unavailable.
    try {
      await clearAgentConversationMemory({
        userId: conversation.externalUserId,
        channel: conversation.channel as AgentChannel,
      });
    } catch (memoryError) {
      console.error("[agent-web/conversations/patch] clear-memory failed", memoryError);
    }
    return NextResponse.json({
      conversation: {
        ...conversation,
        humanUntil: conversation.humanUntil
          ? conversation.humanUntil.toISOString()
          : null,
      },
    });
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (status === 409) {
      return NextResponse.json({ error: AMO_READONLY_ERROR }, { status: 409 });
    }
    console.error("[agent-web/conversations/patch]", error);
    return NextResponse.json({ error: "Не удалось обновить режим" }, { status: 500 });
  }
}
