import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { getOrCreateAgentSettings } from "@/lib/agent-settings";
import { AGENT_SETTINGS_ID } from "@/lib/agent-settings-defaults";
import {
  getInstagramAdminValues,
  getInstagramConnectionStatus,
} from "@/lib/instagram";
import {
  applyMetaCredsFromSettings,
  hydrateMetaChannelCreds,
  mergeInstagramCredPatch,
  parseInstagramCreds,
  validateMetaCredPatch,
} from "@/lib/meta-channel-creds";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  await hydrateMetaChannelCreds(true);
  return NextResponse.json({
    instagram: getInstagramConnectionStatus(),
    values: getInstagramAdminValues(),
  });
}

/** Save Instagram credentials from agent console (partial update; empty = keep). */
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
  const merged = mergeInstagramCredPatch(
    parseInstagramCreds(settings.instagramCreds),
    patch
  );

  const updated = await prisma.agentSettings.update({
    where: { id: AGENT_SETTINGS_ID },
    data: { instagramCreds: merged },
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
    instagram: getInstagramConnectionStatus(),
    values: getInstagramAdminValues(),
  });
}
