import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { fetchLlmProviderStatus } from "@/lib/agent-client";
import {
  getOrCreateAgentSettings,
  parseAgentSettingsInput,
  toAgentSettingsDTO,
} from "@/lib/agent-settings";
import {
  AGENT_SETTINGS_ID,
  DEFAULT_SALES_KNOWLEDGE,
} from "@/lib/agent-settings-defaults";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const [settings, providers] = await Promise.all([
      getOrCreateAgentSettings(),
      fetchLlmProviderStatus(),
    ]);
    return NextResponse.json({
      settings: toAgentSettingsDTO(settings),
      providers,
    });
  } catch (error) {
    console.error("[agent-web/api/admin/agent-settings GET]", error);
    return NextResponse.json({ error: "Не удалось загрузить настройки" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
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

    // Fields omitted by the caller keep their stored values, so a save from
    // one screen does not overwrite fields edited on another screen.
    const current = toAgentSettingsDTO(await getOrCreateAgentSettings());
    const merged = { ...current, ...patch };
    const parsed = parseAgentSettingsInput(merged);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    const update: Partial<typeof parsed.data> = {};
    const assign = <K extends keyof typeof parsed.data>(key: K) => {
      if (parsed.data[key] !== undefined) update[key] = parsed.data[key];
    };
    for (const key of [
      "salesEnabled",
      "instagramEnabled",
      "instagramDirectEnabled",
      "instagramCommentsEnabled",
      "whatsappEnabled",
      "wazzupEnabled",
      "threadsEnabled",
      "llmModel",
      "promptBase",
      "welcomeMessage",
      "managerName",
    ] as const) {
      if (key in patch) assign(key);
    }
    if ("knowledgeBase" in patch) assign("knowledgeBase");
    if ("inboundIdleSec" in patch || "inboundIdleMs" in patch) assign("inboundIdleMs");
    if (
      "inboundMaxWaitSec" in patch ||
      "inboundMaxWaitMs" in patch ||
      "inboundIdleSec" in patch ||
      "inboundIdleMs" in patch
    ) {
      assign("inboundMaxWaitMs");
    }
    if ("extraInstructions" in patch) assign("extraInstructions");

    const settings = await prisma.agentSettings.upsert({
      where: { id: AGENT_SETTINGS_ID },
      create: {
        id: AGENT_SETTINGS_ID,
        knowledgeBase: DEFAULT_SALES_KNOWLEDGE,
        ...parsed.data,
      },
      update,
    });

    return NextResponse.json({ settings: toAgentSettingsDTO(settings) });
  } catch (error) {
    console.error("[agent-web/api/admin/agent-settings PUT]", error);
    return NextResponse.json({ error: "Не удалось сохранить настройки" }, { status: 500 });
  }
}
