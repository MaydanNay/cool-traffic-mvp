import { AGENT_SETTINGS_ID } from "@/lib/agent-settings-defaults";
import {
  applyMetaCredsFromSettings,
  getCachedTelegramCreds,
  mergeCredValue,
  parseTelegramCreds,
} from "@/lib/integrations/meta/meta-channel-creds";
import { prisma } from "@/lib/prisma";

const PLACEHOLDER_RE =
  /^(change-me|your-|xxx|todo|placeholder|replace|insert|<|\{)/i;

function isPlaceholder(value: string): boolean {
  if (!value) return true;
  return PLACEHOLDER_RE.test(value);
}

function maskSecret(value: string): string | null {
  if (!value || isPlaceholder(value)) return null;
  return "••••••••";
}

/** Bot token: DB (agent console) preferred, CLIENT_BOT_TOKEN as fallback. */
export function getTelegramBotToken(): string {
  const db = getCachedTelegramCreds();
  return mergeCredValue(db.botToken, (process.env.CLIENT_BOT_TOKEN || "").trim());
}

export function areTelegramCredentialsConfigured(): boolean {
  return !isPlaceholder(getTelegramBotToken());
}

export type TelegramBotProfile = {
  id: number;
  username: string | null;
  name: string | null;
};

export async function fetchTelegramBotProfile(
  token: string
): Promise<TelegramBotProfile | null> {
  if (isPlaceholder(token)) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(10_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      result?: { id?: number; username?: string; first_name?: string };
    };
    if (!res.ok || !data.ok || !data.result?.id) return null;
    return {
      id: data.result.id,
      username: data.result.username?.trim() || null,
      name: data.result.first_name?.trim() || null,
    };
  } catch {
    return null;
  }
}

/**
 * If console has no telegramCreds yet but CLIENT_BOT_TOKEN is set in .env,
 * copy it into DB so the admin form shows the live token.
 */
export async function ensureTelegramCredsImportedFromEnv(): Promise<void> {
  const settings = await prisma.agentSettings.findUnique({
    where: { id: AGENT_SETTINGS_ID },
    select: {
      telegramCreds: true,
      instagramCreds: true,
      whatsappCreds: true,
      threadsCreds: true,
    },
  });
  const current = parseTelegramCreds(settings?.telegramCreds);
  if (current.botToken) {
    applyMetaCredsFromSettings(settings);
    return;
  }

  const envToken = (process.env.CLIENT_BOT_TOKEN || "").trim();
  if (isPlaceholder(envToken)) {
    applyMetaCredsFromSettings(settings);
    return;
  }

  if (!settings) {
    // Row will be created by getOrCreateAgentSettings before this is called.
    return;
  }

  const updated = await prisma.agentSettings.update({
    where: { id: AGENT_SETTINGS_ID },
    data: { telegramCreds: { botToken: envToken } },
    select: {
      telegramCreds: true,
      instagramCreds: true,
      whatsappCreds: true,
      threadsCreds: true,
    },
  });
  applyMetaCredsFromSettings(updated);
}

export type TelegramConnectionStatus = {
  ready: boolean;
  missing: string[];
  /** Token is never returned — empty form field means “keep existing”. */
  botToken: string;
  botUsername: string | null;
  botName: string | null;
  fields: Array<{
    key: string;
    label: string;
    required: boolean;
    configured: boolean;
    preview: string | null;
  }>;
};

export async function getTelegramConnectionStatus(): Promise<TelegramConnectionStatus> {
  const token = getTelegramBotToken();
  const configured = !isPlaceholder(token);
  const profile = configured ? await fetchTelegramBotProfile(token) : null;
  // Green only when Telegram accepts the token (getMe ok).
  const ready = Boolean(configured && profile);
  return {
    ready,
    missing: configured ? (ready ? [] : ["CLIENT_BOT_TOKEN (невалидный)"]) : ["CLIENT_BOT_TOKEN"],
    // Token is never returned. An empty form field means “keep existing”.
    botToken: "",
    botUsername: profile?.username || null,
    botName: profile?.name || null,
    fields: [
      {
        key: "CLIENT_BOT_TOKEN",
        label: "Bot Token",
        required: true,
        configured,
        preview: maskSecret(token),
      },
    ],
  };
}
