import crypto from "crypto";
import { claimDurableEvent } from "@/lib/inbound-store";
import {
  getCachedThreadsCreds,
  mergeCredValue,
} from "@/lib/integrations/meta/meta-channel-creds";

const PLACEHOLDER_RE =
  /^(change-me|your-|xxx|todo|placeholder|replace|insert|<|\{)/i;

export type ThreadsEnvKey =
  | "THREADS_APP_ID"
  | "THREADS_APP_SECRET"
  | "THREADS_ACCESS_TOKEN"
  | "THREADS_USER_ID"
  | "THREADS_VERIFY_TOKEN"
  | "THREADS_API_VERSION";

export type ThreadsFieldStatus = {
  key: ThreadsEnvKey;
  label: string;
  required: boolean;
  configured: boolean;
  preview: string | null;
};

export type ThreadsConnectionStatus = {
  enabled: boolean;
  ready: boolean;
  missing: string[];
  webhookUrl: string;
  apiVersion: string;
  fields: ThreadsFieldStatus[];
};

export type ThreadsPlatformMeta = {
  lastReplyId: string;
  rootPostId?: string | null;
};

function readEnv(key: string): string {
  return (process.env[key] ?? "").trim();
}

function isPlaceholder(value: string): boolean {
  if (!value) return true;
  return PLACEHOLDER_RE.test(value);
}

function maskSecret(value: string, opts?: { revealEnds?: boolean }): string | null {
  if (!value || isPlaceholder(value)) return null;
  if (!opts?.revealEnds) return "••••••••";
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export function getThreadsConfig() {
  const db = getCachedThreadsCreds();
  const apiVersionRaw =
    mergeCredValue(db.apiVersion, readEnv("THREADS_API_VERSION")) || "v1.0";
  const apiVersion = apiVersionRaw.startsWith("v") ? apiVersionRaw : `v${apiVersionRaw}`;
  return {
    appId: mergeCredValue(db.appId, readEnv("THREADS_APP_ID")),
    appSecret: mergeCredValue(db.appSecret, readEnv("THREADS_APP_SECRET")),
    accessToken: mergeCredValue(db.accessToken, readEnv("THREADS_ACCESS_TOKEN")),
    threadsUserId: mergeCredValue(db.threadsUserId, readEnv("THREADS_USER_ID")),
    verifyToken: mergeCredValue(db.verifyToken, readEnv("THREADS_VERIFY_TOKEN")),
    apiVersion,
  };
}

/** Full current values for admin console form prefill (auth-gated by route). */
export function getThreadsAdminValues() {
  const cfg = getThreadsConfig();
  const pick = (v: string) => (isPlaceholder(v) ? "" : v);
  return {
    appId: pick(cfg.appId),
    appSecret: "",
    accessToken: "",
    threadsUserId: pick(cfg.threadsUserId),
    verifyToken: "",
    apiVersion: pick(cfg.apiVersion) || "v1.0",
  };
}

export function getThreadsWebhookUrl(): string {
  const base = (
    process.env.AGENT_PUBLIC_URL ||
    process.env.CRM_WEBAPP_URL ||
    "http://localhost:3003"
  )
    .trim()
    .replace(/\/$/, "")
    .replace(/\/admin$/, "");
  return `${base}/api/webhooks/threads`;
}

export function areThreadsCredentialsConfigured(): boolean {
  const cfg = getThreadsConfig();
  return (
    !isPlaceholder(cfg.appId) &&
    !isPlaceholder(cfg.appSecret) &&
    !isPlaceholder(cfg.accessToken) &&
    !isPlaceholder(cfg.threadsUserId) &&
    !isPlaceholder(cfg.verifyToken)
  );
}

export function getThreadsConnectionStatus(): ThreadsConnectionStatus {
  const cfg = getThreadsConfig();
  const fields: ThreadsFieldStatus[] = [
    {
      key: "THREADS_APP_ID",
      label: "Meta App ID",
      required: true,
      configured: !isPlaceholder(cfg.appId),
      preview: maskSecret(cfg.appId, { revealEnds: true }),
    },
    {
      key: "THREADS_APP_SECRET",
      label: "Meta App Secret",
      required: true,
      configured: !isPlaceholder(cfg.appSecret),
      preview: maskSecret(cfg.appSecret),
    },
    {
      key: "THREADS_ACCESS_TOKEN",
      label: "Threads Access Token",
      required: true,
      configured: !isPlaceholder(cfg.accessToken),
      preview: maskSecret(cfg.accessToken),
    },
    {
      key: "THREADS_USER_ID",
      label: "Threads User ID",
      required: true,
      configured: !isPlaceholder(cfg.threadsUserId),
      preview: maskSecret(cfg.threadsUserId, { revealEnds: true }),
    },
    {
      key: "THREADS_VERIFY_TOKEN",
      label: "Webhook Verify Token",
      required: true,
      configured: !isPlaceholder(cfg.verifyToken),
      preview: maskSecret(cfg.verifyToken),
    },
    {
      key: "THREADS_API_VERSION",
      label: "API version (необяз.)",
      required: false,
      configured: !isPlaceholder(cfg.apiVersion),
      preview: cfg.apiVersion || null,
    },
  ];
  const missing = fields.filter((f) => f.required && !f.configured).map((f) => f.key);
  return {
    // Channel on/off lives in AgentSettings.threadsEnabled (UI toggle); this flag
    // only mirrors “creds look complete” for API consumers that expect `enabled`.
    enabled: missing.length === 0,
    ready: missing.length === 0,
    missing,
    webhookUrl: getThreadsWebhookUrl(),
    apiVersion: cfg.apiVersion,
    fields,
  };
}

export function verifyThreadsWebhookToken(
  mode: string | null,
  token: string | null
): boolean {
  if (mode !== "subscribe" || !token) return false;
  const expected = getThreadsConfig().verifyToken;
  if (isPlaceholder(expected)) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyThreadsSignature(
  rawBody: string,
  signatureHeader: string | null
): boolean {
  const secret = getThreadsConfig().appSecret;
  if (isPlaceholder(secret) || !signatureHeader?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const provided = signatureHeader.slice("sha256=".length);
  try {
    const a = Buffer.from(expected, "hex");
    const b = Buffer.from(provided, "hex");
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Map Threads sender id → agent userId (namespaced, never collides with TG/IG). */
export function threadsSenderToAgentUserId(senderId: string): string {
  const trimmed = senderId.trim();
  const digest = crypto.createHash("sha256").update(`th:${trimmed}`).digest("hex");
  const numeric = BigInt(`0x${digest.slice(0, 15)}`).toString().replace(/\D/g, "").slice(0, 18);
  return `8${numeric}`.slice(0, 20);
}

export function claimThreadsEventId(id: string | undefined | null): boolean {
  if (!id) return true;
  return claimDurableEvent("threads", id);
}

export function parseThreadsPlatformMeta(value: unknown): ThreadsPlatformMeta | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const lastReplyId =
    typeof row.lastReplyId === "string" ? row.lastReplyId.trim() : "";
  if (!lastReplyId) return null;
  return {
    lastReplyId,
    rootPostId:
      typeof row.rootPostId === "string" ? row.rootPostId.trim() || null : null,
  };
}

export async function sendThreadsTextReply(params: {
  replyToId: string;
  text: string;
}): Promise<{ ok: true; mediaId?: string } | { ok: false; error: string }> {
  const cfg = getThreadsConfig();
  if (isPlaceholder(cfg.accessToken) || isPlaceholder(cfg.threadsUserId)) {
    return { ok: false, error: "Threads токен / User ID не настроены" };
  }
  const text = params.text.trim().slice(0, 500);
  if (!text) return { ok: false, error: "Пустое сообщение" };
  const replyToId = params.replyToId.trim();
  if (!replyToId) return { ok: false, error: "Нет reply_to_id для ответа" };

  // Meta docs: form-urlencoded body (not query string), graph.threads.net
  const base = `https://graph.threads.net/${cfg.apiVersion}/${encodeURIComponent(cfg.threadsUserId)}`;

  async function postForm(
    path: string,
    fields: Record<string, string>
  ): Promise<{ ok: boolean; status: number; data: { id?: string; error?: { message?: string } } }> {
    const body = new URLSearchParams({
      ...fields,
      access_token: cfg.accessToken,
    });
    const res = await fetch(`${base}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string };
    };
    return { ok: res.ok, status: res.status, data };
  }

  try {
    const create = await postForm("threads", {
      media_type: "TEXT",
      text,
      reply_to_id: replyToId,
    });
    if (!create.ok || !create.data.id) {
      return {
        ok: false,
        error: create.data.error?.message || `Threads create ${create.status}`,
      };
    }

    const publish = await postForm("threads_publish", {
      creation_id: create.data.id,
    });
    if (!publish.ok) {
      return {
        ok: false,
        error: publish.data.error?.message || `Threads publish ${publish.status}`,
      };
    }
    return { ok: true, mediaId: publish.data.id };
  } catch (error) {
    console.error("[threads] send failed", error);
    return { ok: false, error: "Не удалось отправить в Threads" };
  }
}

export type ThreadsInbound = {
  senderId: string;
  displayName: string | null;
  text: string;
  replyId: string;
  rootPostId: string | null;
};

/**
 * Extract inbound reply/mention events from Meta Threads webhooks.
 * Supports common shapes documented for `replies` / `mentions` fields.
 */
export function extractInboundThreadsTexts(payload: unknown): ThreadsInbound[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as {
    object?: string;
    entry?: Array<{
      id?: string;
      changes?: Array<{
        field?: string;
        value?: Record<string, unknown>;
      }>;
    }>;
  };

  if (root.object !== "threads") return [];

  const cfg = getThreadsConfig();
  const ourId = cfg.threadsUserId;
  const out: ThreadsInbound[] = [];

  for (const entry of root.entry ?? []) {
    if (
      ourId &&
      !isPlaceholder(ourId) &&
      entry.id &&
      entry.id.trim() &&
      entry.id.trim() !== ourId
    ) {
      continue;
    }
    for (const change of entry.changes ?? []) {
      const field = (change.field || "").toLowerCase();
      if (field !== "replies" && field !== "mentions") continue;
      const value = change.value;
      if (!value || typeof value !== "object") continue;

      const replyId =
        (typeof value.id === "string" && value.id.trim()) ||
        (typeof value.reply_id === "string" && value.reply_id.trim()) ||
        "";
      if (!replyId) continue;

      const from =
        value.from && typeof value.from === "object" && !Array.isArray(value.from)
          ? (value.from as Record<string, unknown>)
          : null;
      const senderId =
        (from && typeof from.id === "string" && from.id.trim()) ||
        (typeof value.username === "string" && value.username.trim()) ||
        (from && typeof from.username === "string" && from.username.trim()) ||
        "";
      if (!senderId) continue;
      // Skip our own echoes when sender matches our Threads user id.
      if (ourId && !isPlaceholder(ourId) && senderId === ourId) continue;

      const username =
        (from && typeof from.username === "string" && from.username.trim()) ||
        (typeof value.username === "string" && value.username.trim()) ||
        null;
      const textRaw = typeof value.text === "string" ? value.text.trim() : "";
      const text = textRaw || (field === "mentions" ? "[упоминание в Threads]" : "[ответ в Threads]");

      const rootPost =
        value.root_post && typeof value.root_post === "object" && !Array.isArray(value.root_post)
          ? (value.root_post as { id?: unknown }).id
          : null;
      const rootPostId = typeof rootPost === "string" ? rootPost.trim() : null;

      out.push({
        senderId,
        displayName: username ? `@${username.replace(/^@/, "")}` : null,
        text: text.slice(0, 4000),
        replyId,
        rootPostId,
      });
    }
  }
  return out;
}
