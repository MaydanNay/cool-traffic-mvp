import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { parseLeadStatus } from "@/lib/lead-status";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

const leadSelect = {
  id: true,
  name: true,
  phone: true,
  email: true,
  source: true,
  status: true,
  quizAnswers: true,
  quizFit: true,
  telegramUserId: true,
  channel: true,
  platformUserId: true,
  username: true,
  notes: true,
  createdAt: true,
} as const;

function serializeLead(
  lead: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    source: string | null;
    status: string;
    quizAnswers: unknown;
    quizFit: string | null;
    telegramUserId: string | null;
    channel: string | null;
    platformUserId: string | null;
    username: string | null;
    notes: string | null;
    createdAt: Date;
  },
  conversationId: string | null = null
) {
  return {
    ...lead,
    shortId: lead.id.split("-")[0],
    conversationId,
    createdAt: lead.createdAt.toISOString(),
  };
}

async function conversationIdForLead(
  lead: { channel: string | null; platformUserId: string | null; telegramUserId: string | null },
  workspaceId: string
): Promise<string | null> {
  if (!lead.channel) return null;
  const ids = [lead.platformUserId, lead.telegramUserId].filter(
    (v): v is string => Boolean(v && v.trim())
  );
  if (!ids.length) return null;
  const conv = await prisma.agentConversation.findFirst({
    where: {
      workspaceId,
      channel: lead.channel as
        | "telegram"
        | "instagram"
        | "whatsapp"
        | "wazzup"
        | "threads"
        | "test",
      OR: [{ platformUserId: { in: ids } }, { externalUserId: { in: ids } }],
    },
    orderBy: { lastMessageAt: "desc" },
    select: { id: true },
  });
  return conv?.id ?? null;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const auth = await authorizeCrmFromRequest(
      request,
      new URL(request.url).searchParams.get("workspaceId")
    );
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    const lead = await prisma.lead.findFirst({
      where: { id, workspaceId: auth.actor.workspaceId },
      select: leadSelect,
    });

    if (!lead) {
      return NextResponse.json({ error: "Заявка не найдена" }, { status: 404 });
    }

    const conversationId = await conversationIdForLead(lead, auth.actor.workspaceId);
    return NextResponse.json({ lead: serializeLead(lead, conversationId) });
  } catch (error) {
    console.error("[agent-web/api/admin/leads/[id] GET]", error);
    return NextResponse.json({ error: "Не удалось загрузить заявку" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const auth = await authorizeCrmFromRequest(
      request,
      new URL(request.url).searchParams.get("workspaceId")
    );
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    if (auth.actor.role === "viewer") {
      return NextResponse.json({ error: "Наблюдатель не может менять заявки" }, { status: 403 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }

    const bodyRecord = body as Record<string, unknown>;
    const data: {
      status?: "NEW" | "CONTACTED" | "QUALIFIED" | "CONVERTED" | "REJECTED";
      notes?: string | null;
    } = {};

    if ("status" in bodyRecord) {
      const status = parseLeadStatus(bodyRecord.status);
      if (!status) {
        return NextResponse.json({ error: "Укажите корректный статус" }, { status: 400 });
      }
      data.status = status;
    }

    if ("notes" in bodyRecord) {
      if (bodyRecord.notes != null && typeof bodyRecord.notes !== "string") {
        return NextResponse.json({ error: "notes должен быть строкой" }, { status: 400 });
      }
      const notes = typeof bodyRecord.notes === "string" ? bodyRecord.notes.trim() : "";
      if (notes.length > 20_000) {
        return NextResponse.json({ error: "Обращения длиннее 20 000 знаков, сократите текст" }, { status: 400 });
      }
      data.notes = notes || null;
    }

    if (!("status" in data) && !("notes" in data)) {
      return NextResponse.json(
        { error: "Укажите status и/или notes для обновления" },
        { status: 400 }
      );
    }

    const { id } = await context.params;
    const where = { id, workspaceId: auth.actor.workspaceId };
    // notesBase: текст, который видел менеджер. AI дописывает обращения сам, его строки нельзя затереть.
    const base = bodyRecord.notesBase;
    const seen =
      "notes" in data && typeof base === "string"
        ? base
          ? { notes: base }
          : { OR: [{ notes: null }, { notes: "" }] }
        : {};
    const { count } = await prisma.lead.updateMany({ where: { ...where, ...seen }, data });
    const lead = await prisma.lead.findFirst({ where, select: leadSelect });
    if (!lead) {
      return NextResponse.json({ error: "Заявка не найдена" }, { status: 404 });
    }

    const conversationId = await conversationIdForLead(lead, auth.actor.workspaceId);
    if (!count) {
      return NextResponse.json(
        { error: "Обращения изменились, пока вы писали", lead: serializeLead(lead, conversationId) },
        { status: 409 }
      );
    }
    return NextResponse.json({ lead: serializeLead(lead, conversationId) });
  } catch (error) {
    console.error("[agent-web/api/admin/leads/[id] PATCH]", error);
    return NextResponse.json({ error: "Не удалось обновить заявку" }, { status: 500 });
  }
}
