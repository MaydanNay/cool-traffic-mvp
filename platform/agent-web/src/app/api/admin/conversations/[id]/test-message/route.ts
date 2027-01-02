import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { callSalesConsultant } from "@/lib/agent-client";
import { appendTestExchange, getConversationWithMessages } from "@/lib/conversations";
import { AMO_READONLY_ERROR, isAmoReadonlyConversation } from "@/lib/amo-readonly";
import { BITRIX_READONLY_ERROR, isBitrixReadonlyConversation } from "@/lib/bitrix24";

type Ctx = { params: Promise<{ id: string }> };

export const maxDuration = 90;

export async function POST(request: Request, context: Ctx) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const message =
    body && typeof body === "object" && typeof (body as { message?: unknown }).message === "string"
      ? (body as { message: string }).message.trim()
      : "";

  if (!message || message.length > 4000) {
    return NextResponse.json({ error: "Некорректное сообщение" }, { status: 400 });
  }

  const conversation = await getConversationWithMessages(id, auth.actor.workspaceId);
  if (isAmoReadonlyConversation(conversation)) {
    return NextResponse.json({ error: AMO_READONLY_ERROR }, { status: 409 });
  }
  if (isBitrixReadonlyConversation(conversation)) {
    return NextResponse.json({ error: BITRIX_READONLY_ERROR }, { status: 409 });
  }
  if (!conversation || conversation.channel !== "test") {
    return NextResponse.json({ error: "Только для тест-чатов" }, { status: 400 });
  }

  if (conversation.mode === "HUMAN") {
    return NextResponse.json(
      { error: "Диалог в режиме оператора — ответьте вручную" },
      { status: 409 }
    );
  }

  const result = await callSalesConsultant({
    message,
    userId: conversation.externalUserId,
    channel: "test",
    platformUserId: conversation.platformUserId || conversation.externalUserId,
    displayName: conversation.displayName || "Тест-чат",
    bypassDisabled: true,
  });

  if (!result.ok) {
    if (result.handoff) {
      return NextResponse.json(
        { error: "Диалог в режиме оператора — ответьте вручную" },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: result.error, reply: result.reply },
      { status: result.status >= 400 ? result.status : 502 }
    );
  }

  if (result.silent) {
    return NextResponse.json({
      reply: "",
      silent: true,
      suggestApply: false,
      model: "keyword",
    });
  }

  // Agent already persisted via /api/chat for sales; if conversationId differs, sync.
  if (!result.conversationId || result.conversationId !== id) {
    try {
      await appendTestExchange({
        conversationId: id,
        userContent: message,
        assistantContent: result.reply,
        meta: { model: result.model },
      });
    } catch (error) {
      console.error("[agent-web/test-message] append failed", error);
    }
  }

  return NextResponse.json({
    reply: result.reply,
    suggestApply: result.suggestApply,
    model: result.model,
  });
}
