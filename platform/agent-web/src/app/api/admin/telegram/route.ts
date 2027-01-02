import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { getOrCreateAgentSettings } from "@/lib/agent-settings";
import { AGENT_SETTINGS_ID } from "@/lib/agent-settings-defaults";
import {
  applyMetaCredsFromSettings,
  hydrateMetaChannelCreds,
  mergeTelegramCredPatch,
  parseTelegramCreds,
  validateMetaCredPatch,
} from "@/lib/meta-channel-creds";
import { prisma } from "@/lib/prisma";
import {
  ensureTelegramCredsImportedFromEnv,
  getTelegramConnectionStatus,
} from "@/lib/telegram-channel";

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  await getOrCreateAgentSettings();
  await ensureTelegramCredsImportedFromEnv();
  await hydrateMetaChannelCreds(true);
  return NextResponse.json({ telegram: await getTelegramConnectionStatus() });
}

/** Save Telegram bot token from agent console (empty = keep). */
export async function PUT(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const patch = body as Record<string, unknown>;
  const validated = validateMetaCredPatch(patch);
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 });
  }

  const settings = await getOrCreateAgentSettings();
  const merged = mergeTelegramCredPatch(
    parseTelegramCreds(settings.telegramCreds),
    patch
  );

  const updated = await prisma.agentSettings.update({
    where: { id: AGENT_SETTINGS_ID },
    data: { telegramCreds: merged },
    select: {
      instagramCreds: true,
      whatsappCreds: true,
      telegramCreds: true,
      threadsCreds: true,
    },
  });
  applyMetaCredsFromSettings(updated);

  return NextResponse.json({
    ok: true,
    telegram: await getTelegramConnectionStatus(),
  });
}
