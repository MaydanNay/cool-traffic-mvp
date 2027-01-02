import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import {
  analyticsEnabled,
  loadAnalyticsConsoleState,
  parseAnalyticsSettingsInput,
} from "@/lib/analytics-settings";
import { prisma } from "@/lib/prisma";
import { getAdminTelegramIds } from "@/lib/admin-access";
import { LLM_MODEL_OPTIONS } from "@/lib/llm-models";

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!analyticsEnabled()) return NextResponse.json({ enabled: false });
  try {
    const state = await loadAnalyticsConsoleState();
    return NextResponse.json({
      enabled: true,
      settings: state.settings,
      recipients: state.recipients,
      managers: state.managers,
      allowlistChatIds: [...getAdminTelegramIds()].map(String),
      models: LLM_MODEL_OPTIONS,
    });
  } catch (error) {
    console.error("[agent-web/analytics/settings GET]", error);
    return NextResponse.json({ error: "Не удалось загрузить настройки контроля" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  if (!analyticsEnabled()) return NextResponse.json({ error: "Аналитика выключена" }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  const parsed = parseAnalyticsSettingsInput(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    await prisma.analyticsSettings.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        ...parsed.data,
        holidays: parsed.data.holidays,
      },
      update: {
        ...parsed.data,
        holidays: parsed.data.holidays,
      },
    });
    const excluded = (body as { excludedManagerIds?: unknown }).excludedManagerIds;
    if (Array.isArray(excluded)) {
      const ids = excluded.map((id) => Number(id)).filter((id) => Number.isFinite(id));
      await prisma.amoUser.updateMany({ data: { isExcluded: false } });
      if (ids.length) {
        await prisma.amoUser.updateMany({
          where: { amoUserId: { in: ids } },
          data: { isExcluded: true },
        });
      }
    }
    const recipients = (body as { recipients?: unknown }).recipients;
    if (Array.isArray(recipients)) {
      const keep: string[] = [];
      for (const item of recipients) {
        if (!item || typeof item !== "object") continue;
        const row = item as Record<string, unknown>;
        const telegramChatId = String(row.telegramChatId || "").trim();
        if (!telegramChatId) continue;
        const saved = await prisma.reportRecipient.upsert({
          where: { telegramChatId },
          create: {
            telegramChatId,
            name: String(row.name || telegramChatId),
            role: row.role === "ROP" ? "ROP" : "OWNER",
            alertsEnabled: row.alertsEnabled !== false,
            reportEnabled: row.reportEnabled !== false,
          },
          update: {
            name: String(row.name || telegramChatId),
            role: row.role === "ROP" ? "ROP" : "OWNER",
            alertsEnabled: row.alertsEnabled !== false,
            reportEnabled: row.reportEnabled !== false,
          },
        });
        keep.push(saved.id);
      }
      await prisma.reportRecipient.deleteMany({ where: { id: { notIn: keep } } });
    }
    const state = await loadAnalyticsConsoleState();
    return NextResponse.json({ ok: true, ...state, enabled: true });
  } catch (error) {
    console.error("[agent-web/analytics/settings PUT]", error);
    return NextResponse.json({ error: "Не удалось сохранить настройки" }, { status: 500 });
  }
}
