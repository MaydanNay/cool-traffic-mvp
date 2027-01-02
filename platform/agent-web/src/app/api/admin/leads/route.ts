import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { parseLeadStatus } from "@/lib/lead-status";
import { MANUAL_LEAD_SOURCE, parseManualLeadInput } from "@/lib/manual-leads";
import { upsertManualLead } from "@/lib/manual-lead-upsert";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    const auth = await authorizeCrmFromRequest(
      request,
      new URL(request.url).searchParams.get("workspaceId")
    );
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { searchParams } = new URL(request.url);
    const statusParam = searchParams.get("status");
    const status = statusParam ? parseLeadStatus(statusParam) : null;
    if (statusParam && !status) {
      return NextResponse.json({ error: "Некорректный статус" }, { status: 400 });
    }

    const limitRaw = Number(searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 50;

    const leads = await prisma.lead.findMany({
      where: { workspaceId: auth.actor.workspaceId, ...(status ? { status } : {}) },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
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
      },
    });

    // Best-effort conversation ids for avatars (batched).
    const conversationIds = await Promise.all(
      leads.map(async (lead) => {
        if (!lead.channel) return null;
        const ids = [lead.platformUserId, lead.telegramUserId].filter(
          (v): v is string => Boolean(v && v.trim())
        );
        if (!ids.length) return null;
        const conv = await prisma.agentConversation.findFirst({
          where: {
            workspaceId: auth.actor.workspaceId,
            channel: lead.channel,
            OR: [
              { platformUserId: { in: ids } },
              { externalUserId: { in: ids } },
            ],
          },
          orderBy: { lastMessageAt: "desc" },
          select: { id: true },
        });
        return conv?.id ?? null;
      })
    );

    return NextResponse.json({
      leads: leads.map((lead, i) => ({
        ...lead,
        shortId: lead.id.split("-")[0],
        conversationId: conversationIds[i],
        createdAt: lead.createdAt.toISOString(),
      })),
    });
  } catch (error) {
    console.error("[agent-web/api/admin/leads]", error);
    return NextResponse.json({ error: "Не удалось загрузить заявки" }, { status: 500 });
  }
}

/** Create a single manual contact/lead. */
export async function POST(request: Request) {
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

    const parsed = parseManualLeadInput(
      body && typeof body === "object" ? (body as Record<string, unknown>) : {}
    );
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    const result = await upsertManualLead(parsed.data, MANUAL_LEAD_SOURCE, auth.actor.workspaceId);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }

    const lead = await prisma.lead.findUnique({
      where: { id: result.id },
      select: {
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
        createdAt: true,
      },
    });

    return NextResponse.json(
      {
        lead: lead
          ? {
              ...lead,
              shortId: lead.id.split("-")[0],
              createdAt: lead.createdAt.toISOString(),
            }
          : null,
        updated: result.updated,
      },
      { status: result.updated ? 200 : 201 }
    );
  } catch (error) {
    console.error("[agent-web/api/admin/leads POST]", error);
    return NextResponse.json({ error: "Не удалось сохранить контакт" }, { status: 500 });
  }
}
