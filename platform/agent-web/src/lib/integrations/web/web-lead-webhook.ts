import crypto from "node:crypto";
import { flushCrmOutbox } from "@/lib/integrations/outbox";
import { ingestCrmLeadEvent } from "@/lib/crm-service";
import {
  areWazzupCredentialsConfigured,
  getWazzupConfig,
  sendWazzupTextMessage,
} from "@/lib/integrations/meta/wazzup";
import {
  areWhatsAppCredentialsConfigured,
  sendWhatsAppTextMessage,
} from "@/lib/integrations/meta/whatsapp";
import {
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
  normalizeWorkspaceId,
} from "@/lib/workspace-modules";

export const DEFAULT_WEB_LEAD_GREETING =
  "Здравствуйте{namePart}! Спасибо за заявку{formPart}. Подскажите, чем могу помочь?";

export type WebLeadPreferredChannel = "auto" | "wazzup" | "whatsapp";

export type WebLeadWebhookConfig = {
  enabled: boolean;
  secretEnvRef: string;
  secretValue: string;
  autoGreetWhatsApp: boolean;
  greetingTemplate: string;
  preferredChannel: WebLeadPreferredChannel;
};

export type ParsedWebLead = {
  isTestPing: boolean;
  eventId: string;
  name?: string;
  phone?: string;
  email?: string;
  title?: string;
  adId?: string;
  campaignId?: string;
  ctwaClid?: string;
  notes?: string;
};

export type AutoGreetResult = {
  attempted: boolean;
  sent: boolean;
  channel?: "wazzup" | "whatsapp";
  error?: string;
};

export function verifyWebLeadSecret(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function getWebLeadWebhookConfig(
  workspaceIdRaw: string
): Promise<WebLeadWebhookConfig> {
  const workspaceId = normalizeWorkspaceId(workspaceIdRaw);
  const [enabled, cfg] = await Promise.all([
    isWorkspaceModuleEnabled(workspaceId, "web_lead_webhook", { fallback: false }),
    getWorkspaceModuleConfig(workspaceId, "web_lead_webhook"),
  ]);

  const secretEnvRef =
    typeof cfg?.secretEnvRef === "string" && /^[A-Z0-9_]+$/.test(cfg.secretEnvRef.trim())
      ? cfg.secretEnvRef.trim()
      : "WEB_LEAD_WEBHOOK_SECRET";

  const secretValue = (process.env[secretEnvRef] || "").trim();

  const autoGreetWhatsApp = cfg?.autoGreetWhatsApp === true;

  const greetingTemplate =
    typeof cfg?.greetingTemplate === "string" && cfg.greetingTemplate.trim()
      ? cfg.greetingTemplate.trim().slice(0, 1000)
      : DEFAULT_WEB_LEAD_GREETING;

  const rawCh = typeof cfg?.preferredChannel === "string" ? cfg.preferredChannel.trim() : "";
  const preferredChannel: WebLeadPreferredChannel =
    rawCh === "wazzup" || rawCh === "whatsapp" ? rawCh : "auto";

  return {
    enabled,
    secretEnvRef,
    secretValue,
    autoGreetWhatsApp,
    greetingTemplate,
    preferredChannel,
  };
}

function flattenCandidateEntries(
  raw: Record<string, unknown>
): Array<[string, string]> {
  const entries: Array<[string, string]> = [];

  const pushObj = (obj: Record<string, unknown>, prefix = "") => {
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined) continue;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        const val = String(v).trim();
        if (val) entries.push([prefix ? `${prefix}.${k}` : k, val]);
      } else if (
        !prefix &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        (k.toLowerCase() === "contacts" ||
          k.toLowerCase() === "fields" ||
          k.toLowerCase() === "data" ||
          k.toLowerCase() === "utm")
      ) {
        pushObj(v as Record<string, unknown>, k);
      }
    }
  };

  pushObj(raw);
  return entries;
}

function pickField(
  entries: Array<[string, string]>,
  keys: string[]
): { value?: string; matchedKey?: string } {
  const loweredSet = new Set(keys.map((k) => k.toLowerCase()));
  for (const [fullKey, val] of entries) {
    const baseKey = fullKey.includes(".")
      ? fullKey.split(".").pop()!.toLowerCase()
      : fullKey.toLowerCase();
    if (loweredSet.has(fullKey.toLowerCase()) || loweredSet.has(baseKey)) {
      return { value: val, matchedKey: fullKey };
    }
  }
  return {};
}

/**
 * Разбирает входящую заявку от Tilda, Taplink, Marquiz или произвольной веб-формы.
 */
export function parseWebLeadPayload(
  workspaceId: string,
  raw: Record<string, unknown>,
  now = new Date()
): ParsedWebLead {
  if (String(raw.test ?? "").trim().toLowerCase() === "test") {
    return { isTestPing: true, eventId: "tilda-test" };
  }

  const entries = flattenCandidateEntries(raw);
  const usedKeys = new Set<string>(["test", "token", "secret"]);

  const pick = (keys: string[]) => {
    const res = pickField(entries, keys);
    if (res.matchedKey) usedKeys.add(res.matchedKey);
    return res.value;
  };

  const name = pick(["name", "имя", "client_name", "full_name", "fio", "username"]);
  const phone = pick(["phone", "телефон", "tel", "whatsapp", "mobile"]);
  const email = pick(["email", "почта", "mail"]);
  const formName = pick([
    "formname",
    "form_name",
    "formid",
    "title",
    "quiz_name",
    "page_title",
    "source_name",
  ]);
  const adId = pick(["ad_id", "adid", "utm_content"]);
  const campaignId = pick(["campaign_id", "campaignid", "utm_campaign"]);
  const ctwaClid = pick(["ctwa_clid", "fbclid"]);
  const externalId = pick([
    "eventid",
    "event_id",
    "tranid",
    "lead_id",
    "submission_id",
    "id",
  ]);

  const noteLines: string[] = [];
  for (const [k, v] of entries) {
    const base = k.includes(".") ? k.split(".").pop()!.toLowerCase() : k.toLowerCase();
    if (usedKeys.has(k) || base === "token" || base === "secret" || base === "test") {
      continue;
    }
    noteLines.push(`${k}: ${v}`);
  }
  const notes = noteLines.length > 0 ? noteLines.join("\n").slice(0, 2000) : undefined;

  let eventId: string;
  if (externalId) {
    eventId = `web:${workspaceId}:${externalId.slice(0, 80)}`;
  } else {
    const minuteBucket = now.toISOString().slice(0, 16);
    const hash = crypto
      .createHash("sha256")
      .update(`${workspaceId}|${phone || ""}|${email || ""}|${name || ""}|${formName || ""}|${minuteBucket}`)
      .digest("hex")
      .slice(0, 24);
    eventId = `web:${workspaceId}:${hash}`;
  }

  return {
    isTestPing: false,
    eventId,
    name: name?.slice(0, 120),
    phone: phone?.slice(0, 40),
    email: email?.slice(0, 160),
    title: (formName || (name ? `Заявка: ${name}` : "Заявка с сайта")).slice(0, 200),
    adId: adId?.slice(0, 120),
    campaignId: campaignId?.slice(0, 120),
    ctwaClid: ctwaClid?.slice(0, 200),
    notes,
  };
}

export function renderGreetingMessage(
  template: string,
  lead: { name?: string; title?: string }
): string {
  const cleanName = (lead.name || "").trim();
  const cleanTitle = (lead.title || "").trim();
  const namePart = cleanName ? `, ${cleanName}` : "";
  const formPart = cleanTitle ? ` (${cleanTitle})` : "";

  return template
    .replaceAll("{namePart}", namePart)
    .replaceAll("{formPart}", formPart)
    .replaceAll("{name}", cleanName)
    .replaceAll("{form}", cleanTitle)
    .replace(/\s{2,}/g, " ")
    .trim();
}

function normalizeWhatsAppDigits(raw?: string): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10) return null;
  if (digits.length === 11 && digits.startsWith("8")) {
    return `7${digits.slice(1)}`;
  }
  return digits;
}

/**
 * Отправляет приветственное сообщение AI-продавца в WhatsApp (Wazzup или Cloud API).
 * Никогда не бросает исключение — ошибка возвращается в поле error.
 */
export async function sendAutoGreetingForWebLead(params: {
  phone?: string;
  name?: string;
  title?: string;
  config: WebLeadWebhookConfig;
}): Promise<AutoGreetResult> {
  if (!params.config.autoGreetWhatsApp) {
    return { attempted: false, sent: false };
  }

  const digits = normalizeWhatsAppDigits(params.phone);
  if (!digits) {
    return { attempted: false, sent: false };
  }

  const text = renderGreetingMessage(params.config.greetingTemplate, {
    name: params.name,
    title: params.title,
  });
  if (!text) {
    return { attempted: false, sent: false };
  }

  const useWazzup =
    params.config.preferredChannel === "wazzup" ||
    (params.config.preferredChannel === "auto" && areWazzupCredentialsConfigured());

  try {
    if (useWazzup) {
      const wzCfg = getWazzupConfig();
      const res = await sendWazzupTextMessage({
        channelId: wzCfg.channelId,
        chatType: "whatsapp",
        chatId: digits,
        text,
      });
      if (!res.ok) {
        return { attempted: true, sent: false, channel: "wazzup", error: res.error };
      }
      return { attempted: true, sent: true, channel: "wazzup" };
    }

    if (
      params.config.preferredChannel === "whatsapp" ||
      (params.config.preferredChannel === "auto" && areWhatsAppCredentialsConfigured())
    ) {
      const res = await sendWhatsAppTextMessage({ to: digits, text });
      if (!res.ok) {
        return { attempted: true, sent: false, channel: "whatsapp", error: res.error };
      }
      return { attempted: true, sent: true, channel: "whatsapp" };
    }

    return {
      attempted: false,
      sent: false,
      error: "Канал WhatsApp / Wazzup не настроен",
    };
  } catch (err) {
    return {
      attempted: true,
      sent: false,
      error: err instanceof Error ? err.message : "Ошибка отправки приветствия",
    };
  }
}

export async function processWebLeadWebhook(params: {
  workspaceId: string;
  rawPayload: Record<string, unknown>;
  config?: WebLeadWebhookConfig;
  skipAutoGreet?: boolean;
}) {
  const workspaceId = normalizeWorkspaceId(params.workspaceId);
  const parsed = parseWebLeadPayload(workspaceId, params.rawPayload);

  if (parsed.isTestPing) {
    return { ok: true as const, testPing: true as const };
  }

  const config = params.config ?? (await getWebLeadWebhookConfig(workspaceId));

  const res = await ingestCrmLeadEvent({
    workspaceId,
    eventId: parsed.eventId,
    source: "web",
    name: parsed.name,
    phone: parsed.phone,
    email: parsed.email,
    adId: parsed.adId,
    campaignId: parsed.campaignId,
    ctwaClid: parsed.ctwaClid,
    title: parsed.title,
    notes: parsed.notes,
  });

  // Сразу отправляем события в подключённые внешние адаптеры (best-effort)
  await flushCrmOutbox();

  const autoGreet: AutoGreetResult =
    !res.duplicate && !params.skipAutoGreet
      ? await sendAutoGreetingForWebLead({
          phone: parsed.phone,
          name: parsed.name,
          title: parsed.title,
          config,
        })
      : { attempted: false, sent: false };

  return {
    ok: true as const,
    testPing: false as const,
    duplicate: res.duplicate,
    leadId: res.leadId,
    dealId: res.dealId,
    autoGreet,
  };
}
