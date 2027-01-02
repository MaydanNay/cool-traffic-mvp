import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import {
  deleteAllConversations,
  enableAiForAllConversations,
  listConversations,
} from "@/lib/conversations";

const ALLOWED_CHANNELS = new Set(["instagram", "whatsapp", "telegram", "wazzup", "threads"]);

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const url = new URL(request.url);
  const q = url.searchParams.get("q") || undefined;
  const source = url.searchParams.get("source") || undefined;
  const managerRaw = url.searchParams.get("managerId");
  const managerId = managerRaw ? Number(managerRaw) : undefined;
  const waiting = url.searchParams.get("waiting") === "1";
  const problems = url.searchParams.get("problems") === "1";
  const modeRaw = (url.searchParams.get("mode") || "").trim().toUpperCase();
  const mode = modeRaw === "AGENT" || modeRaw === "HUMAN" ? modeRaw : undefined;
  const channelRaw = (url.searchParams.get("channel") || "").trim().toLowerCase();
  const channel = ALLOWED_CHANNELS.has(channelRaw) ? channelRaw : undefined;

  try {
    const conversations = await listConversations({
      workspaceId: auth.actor.workspaceId,
      q,
      source,
      managerId: Number.isFinite(managerId) ? managerId : undefined,
      waiting,
      problems,
      mode,
      channel,
    });
    return NextResponse.json({ conversations });
  } catch (error) {
    console.error("[agent-web/conversations]", error);
    return NextResponse.json({ error: "Не удалось загрузить диалоги" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const auth = await authorizeConsole(request, "write");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json({ error: "Доступно только администратору" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const action =
    body && typeof body === "object" && "action" in body
      ? String((body as { action?: unknown }).action || "")
      : "";

  if (action !== "enable_all_ai") {
    return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
  }

  try {
    const { updated } = await enableAiForAllConversations(auth.actor.workspaceId);
    return NextResponse.json({ ok: true, updated });
  } catch (error) {
    console.error("[agent-web/conversations PATCH]", error);
    return NextResponse.json({ error: "Не удалось обновить диалоги" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const auth = await authorizeConsole(request, "write");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role !== "admin") {
    return NextResponse.json({ error: "Доступно только администратору" }, { status: 403 });
  }

  try {
    const { deleted } = await deleteAllConversations(auth.actor.workspaceId);
    return NextResponse.json({ ok: true, deleted });
  } catch (error) {
    console.error("[agent-web/conversations DELETE]", error);
    return NextResponse.json({ error: "Не удалось удалить диалоги" }, { status: 500 });
  }
}
