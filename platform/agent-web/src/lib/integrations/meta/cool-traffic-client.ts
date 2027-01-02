/**
 * Клиент для асинхронной отправки событий атрибуции и лидов из WhatsApp / Instagram
 * в сервис сквозной аналитики cool-traffic-mvp.
 */

import crypto from "node:crypto";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

export type MetaReferralAttribution = {
  ctwaClid?: string;
  adId?: string;
  campaignId?: string;
  sourceId?: string;
  sourceType?: string;
  sourceUrl?: string;
  headline?: string;
  ref?: string;
  rawReferral: Record<string, unknown>;
};

export type CoolTrafficWaIgEvent = {
  event_id: string;
  project_id: string;
  source: "whatsapp" | "instagram" | "web" | "meta_leadgen" | "crm";
  event_type: "inbound_message" | "lead_captured" | "qualified_lead" | "purchase" | "sale_cancelled";
  platform_user_id: string;
  phone?: string;
  phone_hash?: string;
  stage?: string;
  value?: number;
  currency?: string;
  ad_id?: string;
  campaign_id?: string;
  ctwa_clid?: string;
  source_id?: string;
  timestamp: string;
  raw_referral?: Record<string, unknown>;
};

export type CoolTrafficConfig = {
  enabled: boolean;
  baseUrl: string;
  projectId: string;
  apiKey: string;
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function getCoolTrafficConfig(): CoolTrafficConfig {
  const baseUrl = (process.env.COOL_TRAFFIC_URL || "").trim().replace(/\/$/, "");
  const enabledFlag = (process.env.COOL_TRAFFIC_ENABLED || "").trim().toLowerCase();
  const enabled = Boolean(baseUrl) && enabledFlag !== "false" && enabledFlag !== "0";
  const projectId = (process.env.COOL_TRAFFIC_PROJECT_ID || "default").trim() || "default";
  const apiKey = (process.env.COOL_TRAFFIC_API_KEY || "").trim();
  return { enabled, baseUrl, projectId, apiKey };
}

/**
 * Формирует детерминированный event_id, одинаковый при повторных доставках и ретраях.
 */
export function buildDeterministicWaIgEventId(params: {
  source: "whatsapp" | "instagram";
  platformUserId: string;
  messageId?: string;
  timestamp?: string | number;
  text?: string;
  kind?: "msg" | "ref";
  rawReferral?: Record<string, unknown>;
}): string {
  const prefix = params.source === "whatsapp" ? "wa" : "ig";
  const mid = params.messageId?.trim();
  if (mid) {
    return `${prefix}:${mid}`;
  }
  const kind = params.kind || "msg";
  const material = [
    params.source,
    kind,
    params.platformUserId.trim(),
    params.timestamp !== undefined ? String(params.timestamp) : "",
    params.text?.trim() || "",
    params.rawReferral ? JSON.stringify(params.rawReferral) : "",
  ].join("|");
  const digest = crypto.createHash("sha256").update(material).digest("hex").slice(0, 24);
  return `${prefix}:${kind}:${digest}`;
}

/**
 * Отправляет нормализованное событие в cool-traffic-mvp с заголовком X-API-Key и ретраями.
 * Не выбрасывает исключения наружу — ошибки логируются, чтобы не ломать основной поток мессенджера.
 */
export async function sendEventToCoolTraffic(
  event: Omit<CoolTrafficWaIgEvent, "project_id"> & { project_id?: string },
  opts?: {
    maxAttempts?: number;
    backoffBaseMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
    config?: CoolTrafficConfig;
    workspaceId?: string;
  }
): Promise<{ ok: boolean; status?: number; skipped?: boolean; error?: string }> {
  const cfg = opts?.config ?? getCoolTrafficConfig();
  if (!cfg.baseUrl) {
    return { ok: true, skipped: true };
  }

  const projectId = (event.project_id || cfg.projectId).trim() || "default";
  const moduleEnabled = opts?.config
    ? cfg.enabled
    : await isWorkspaceModuleEnabled(opts?.workspaceId ?? projectId, "cool_traffic_bridge", {
        fallback: cfg.enabled,
      });

  if (!moduleEnabled) {
    return { ok: true, skipped: true };
  }

  const payload: CoolTrafficWaIgEvent = {
    ...event,
    project_id: projectId,
  };

  const url = `${cfg.baseUrl}/webhooks/wa-ig/${encodeURIComponent(projectId)}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.apiKey) {
    headers["X-API-Key"] = cfg.apiKey;
  }

  const maxAttempts = Math.max(1, opts?.maxAttempts ?? 3);
  const backoffBaseMs = opts?.backoffBaseMs ?? 500;
  const sleepFn = opts?.sleepFn ?? defaultSleep;

  let lastError = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });

      if (res.ok) {
        return { ok: true, status: res.status };
      }

      lastError = `HTTP ${res.status}`;
      await res.body?.cancel().catch(() => {});
      if (res.status !== 429 && res.status < 500) {
        console.error("[cool-traffic-client] запрос отклонён", {
          status: res.status,
          event_id: payload.event_id,
          source: payload.source,
        });
        return { ok: false, status: res.status, error: lastError };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    if (attempt < maxAttempts) {
      await sleepFn(backoffBaseMs * 2 ** (attempt - 1));
    }
  }

  console.error("[cool-traffic-client] не удалось доставить событие после ретраев", {
    error: lastError,
    event_id: payload.event_id,
    source: payload.source,
  });
  return { ok: false, error: lastError };
}
