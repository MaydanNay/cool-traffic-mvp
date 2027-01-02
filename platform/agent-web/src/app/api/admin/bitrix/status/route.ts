import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import {
  getBitrixPortalConfig,
  getBitrixSyncState,
  isBitrixEnabled,
} from "@/lib/bitrix24";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const enabled = await isBitrixEnabled();
  if (!enabled) {
    return NextResponse.json({ enabled: false });
  }

  try {
    const [portalCfg, token, lastWebhook, lastReconcile] = await Promise.all([
      getBitrixPortalConfig(),
      getBitrixSyncState("token_status"),
      getBitrixSyncState("last_webhook"),
      getBitrixSyncState("last_reconcile"),
    ]);

    const since = new Date(Date.now() - 24 * 3600_000);
    const messages24h = await prisma.agentMessage.count({
      where: {
        conversation: { channel: "bitrix24" },
        sentAt: { gte: since },
      },
    });

    const lastWebhookAt = typeof lastWebhook?.at === "string" ? lastWebhook.at : null;
    let webhookAgeHours: number | null = null;
    if (lastWebhookAt) {
      webhookAgeHours = (Date.now() - new Date(lastWebhookAt).getTime()) / 3600_000;
    }

    const hourNow = Number(
      new Intl.DateTimeFormat("en-GB", {
        hour: "numeric",
        hour12: false,
        timeZone: portalCfg.timezone,
      }).format(new Date())
    );
    const inWorkHours = hourNow >= 9 && hourNow < 19;

    const managers = await prisma.bitrixUser.findMany({
      where: { isExcluded: false },
      orderBy: { name: "asc" },
      select: { bitrixUserId: true, name: true },
    });

    return NextResponse.json({
      enabled: true,
      portalUrl: portalCfg.portalUrl,
      hasWebhookUrl: Boolean(portalCfg.webhookUrl),
      timezone: portalCfg.timezone,
      tokenStatus:
        typeof token?.status === "string"
          ? token.status
          : portalCfg.webhookUrl
            ? "configured"
            : "unknown",
      lastWebhookAt,
      lastReconcileAt: typeof lastReconcile?.at === "string" ? lastReconcile.at : null,
      webhookAgeHours,
      webhookStale: inWorkHours && (webhookAgeHours == null || webhookAgeHours >= 2),
      messages24h,
      managers,
    });
  } catch (error) {
    console.error("[agent-web/bitrix/status]", error);
    return NextResponse.json(
      { error: "Не удалось загрузить статус Битрикс24" },
      { status: 500 }
    );
  }
}
