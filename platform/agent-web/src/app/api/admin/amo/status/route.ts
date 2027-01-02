import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { prisma } from "@/lib/prisma";
import { DEFAULT_WORKSPACE_ID } from "@/lib/workspace-modules";

function amoEnabled(): boolean {
  return (process.env.AMO_ENABLED || "").trim().toLowerCase() === "true";
}

async function state(key: string): Promise<Record<string, unknown> | null> {
  const row = await prisma.amoSyncState.findUnique({ where: { key } });
  if (!row || !row.value || typeof row.value !== "object" || Array.isArray(row.value)) {
    return null;
  }
  return row.value as Record<string, unknown>;
}

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  // amoCRM подключена только к основному пространству
  if (!amoEnabled() || auth.actor.workspaceId !== DEFAULT_WORKSPACE_ID) {
    return NextResponse.json({ enabled: false });
  }

  try {
    const [token, lastWebhook, lastReconcile, subscription] = await Promise.all([
      state("token_status"),
      state("last_webhook"),
      state("last_reconcile"),
      state("webhook_subscription"),
    ]);
    const since = new Date(Date.now() - 24 * 3600_000);
    const messages24h = await prisma.agentMessage.count({
      where: {
        conversation: { channel: "amocrm" },
        sentAt: { gte: since },
      },
    });
    const lastWebhookAt = typeof lastWebhook?.at === "string" ? lastWebhook.at : null;
    let webhookAgeHours: number | null = null;
    if (lastWebhookAt) {
      webhookAgeHours = (Date.now() - new Date(lastWebhookAt).getTime()) / 3600_000;
    }
    const tz = process.env.AMO_TIMEZONE || "Asia/Almaty";
    const hourNow = Number(
      new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: tz }).format(
        new Date()
      )
    );
    const inWorkHours = hourNow >= 9 && hourNow < 19;
    const managers = await prisma.amoUser.findMany({
      where: { isExcluded: false },
      orderBy: { name: "asc" },
      select: { amoUserId: true, name: true },
    });
    return NextResponse.json({
      enabled: true,
      accountUrl: process.env.AMO_BASE_URL || null,
      timezone: process.env.AMO_TIMEZONE || "Asia/Almaty",
      tokenStatus: typeof token?.status === "string" ? token.status : "unknown",
      lastWebhookAt,
      lastReconcileAt: typeof lastReconcile?.at === "string" ? lastReconcile.at : null,
      webhookAgeHours,
      webhookStale: inWorkHours && (webhookAgeHours == null || webhookAgeHours >= 2),
      messages24h,
      subscriptionOk: subscription?.ok === true,
      managers,
    });
  } catch (error) {
    console.error("[agent-web/amo/status]", error);
    return NextResponse.json({ error: "Не удалось загрузить статус amoCRM" }, { status: 500 });
  }
}
