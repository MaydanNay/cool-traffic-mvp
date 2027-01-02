import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { getOrCreateAgentSettings } from "@/lib/agent-settings";
import { AGENT_SETTINGS_ID } from "@/lib/agent-settings-defaults";
import {
  applyMetaCredsFromSettings,
  hydrateMetaChannelCreds,
  mergeWhatsAppCredPatch,
  parseWhatsAppCreds,
  validateMetaCredPatch,
} from "@/lib/meta-channel-creds";
import { prisma } from "@/lib/prisma";
import {
  generateWhatsAppVerifyToken,
  getWhatsAppAdminValues,
  getWhatsAppConnectionStatus,
  getWhatsAppWebhookUrl,
  testWhatsAppConnection,
} from "@/lib/whatsapp";

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  await hydrateMetaChannelCreds(true);
  return NextResponse.json({
    whatsapp: getWhatsAppConnectionStatus(),
    values: getWhatsAppAdminValues(),
  });
}

/** Save WhatsApp credentials from agent console (partial update; empty = keep). */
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
  const merged = mergeWhatsAppCredPatch(
    parseWhatsAppCreds(settings.whatsappCreds),
    patch
  );

  const updated = await prisma.agentSettings.update({
    where: { id: AGENT_SETTINGS_ID },
    data: { whatsappCreds: merged },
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
    whatsapp: getWhatsAppConnectionStatus(),
    values: getWhatsAppAdminValues(),
  });
}

/** Дополнительные действия настройки WhatsApp: генерация Verify Token и проверка подключения. */
export async function POST(request: Request) {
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
  const action =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { action?: unknown }).action
      : undefined;

  if (action === "generate_verify_token") {
    const settings = await getOrCreateAgentSettings();
    const verifyToken = generateWhatsAppVerifyToken();
    const merged = mergeWhatsAppCredPatch(
      parseWhatsAppCreds(settings.whatsappCreds),
      { verifyToken }
    );
    const updated = await prisma.agentSettings.update({
      where: { id: AGENT_SETTINGS_ID },
      data: { whatsappCreds: merged },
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
      verifyToken,
      webhookUrl: getWhatsAppWebhookUrl(),
      whatsapp: getWhatsAppConnectionStatus(),
    });
  }

  if (action === "test") {
    await hydrateMetaChannelCreds(true);
    const result = await testWhatsAppConnection();
    return NextResponse.json({
      ...result,
      whatsapp: getWhatsAppConnectionStatus(),
    });
  }

  return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
}
