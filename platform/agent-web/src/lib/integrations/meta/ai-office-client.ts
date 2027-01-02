/**
 * Клиент-мост для неблокирующей передачи событий Instagram (Direct, Stories, комментарии)
 * в отдельный сервис пиксельного города maydi City (ai-city-service).
 *
 * По умолчанию выключен (если AI_OFFICE_URL не задан) и никогда не выбрасывает
 * исключения наружу, чтобы не влиять на обработку сообщений в agent-web.
 */

export type AiOfficeBridgeConfig = {
  enabled: boolean;
  baseUrl: string;
  bridgeSecret: string;
  triggerKeywords: string[];
  sendAll: boolean;
  dmBotEnabled: boolean;
  requireFollow: boolean;
  publicCityUrl: string;
};

export type AiOfficeResidentPayload = {
  igUserId?: string;
  username: string;
  text: string;
  source: "instagram_comment" | "instagram_dm";
  avatarUrl?: string;
  isFollower?: boolean;
  forceConfirm?: boolean;
  referralCode?: string;
};

export type AiOfficeResidentSummary = {
  id: string;
  passport_no: number;
  display_name: string;
  referral_code?: string;
  referrals_count?: number;
  has_pet?: boolean;
  pet_type?: "none" | "cat" | "dog" | "parrot" | "drone";
  is_ambassador?: boolean;
  gift_unlocked?: boolean;
  vehicle_type?: "none" | "scooter" | "car";
  vehicle_color?: string;
};

export type AiOfficeResidentResponseData = {
  resident?: AiOfficeResidentSummary;
  created?: boolean;
  referral_code?: string;
  passport_url?: string;
  referrer_rewarded?: boolean;
  referrer_display_name?: string | null;
  referrer_referrals_count?: number | null;
  referrer_pet_type?: string | null;
};

export type AiOfficeStoryGiftData = {
  resident?: AiOfficeResidentSummary;
  created?: boolean;
  first_gift?: boolean;
  vehicle_type?: "none" | "scooter" | "car";
  gift_text?: string;
  gift_url?: string;
  passport_url?: string;
};

const DEFAULT_TRIGGER_KEYWORDS = [
  "город",
  "засели",
  "хочу",
  "подтверждаю",
  "согласен",
  "согласна",
  "подписался",
  "готово",
  "проверить",
  "maydi",
];

const REF_CODE_RE = /(?:^|[^a-zA-Z0-9а-яА-ЯёЁ])maydi[\s\-_#]*(\d{1,7})(?:\b|$)/i;
const ALWAYS_ALLOWED_DIRECT_RE = /(подписал(?:ся|ась)|готово|проверить)/i;
const SALES_INTENT_RE =
  /(сколько стоит|цена|цены|прайс|тариф|оплат|купить|рассрочк|менеджер|курс|обучен)/i;

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    if (parsed.username || parsed.password) {
      return "";
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return "";
  }
}

export function getAiOfficeBridgeConfig(): AiOfficeBridgeConfig {
  const baseUrl = normalizeBaseUrl(process.env.AI_OFFICE_URL || "");
  const enabledFlag = (process.env.AI_OFFICE_ENABLED || "").trim().toLowerCase();
  const enabled =
    Boolean(baseUrl) && enabledFlag !== "false" && enabledFlag !== "0";
  const bridgeSecret = (process.env.AI_OFFICE_BRIDGE_SECRET || "").trim();

  const dmBotFlag = (process.env.AI_OFFICE_DM_BOT || "").trim().toLowerCase();
  const dmBotEnabled = dmBotFlag !== "false" && dmBotFlag !== "0";

  const reqFollowFlag = (process.env.AI_OFFICE_REQUIRE_FOLLOW || "").trim().toLowerCase();
  const requireFollow = reqFollowFlag !== "false" && reqFollowFlag !== "0";

  const publicCityUrl =
    normalizeBaseUrl(process.env.AI_OFFICE_PUBLIC_CITY_URL || "") ||
    "https://city.maydi.net";

  const rawKeywords = (process.env.AI_OFFICE_TRIGGER_KEYWORDS || "").trim();
  let sendAll = false;
  let triggerKeywords = DEFAULT_TRIGGER_KEYWORDS;
  if (rawKeywords === "*") {
    sendAll = true;
    triggerKeywords = [];
  } else if (rawKeywords) {
    const parsed = rawKeywords
      .split(/[,;]+/)
      .map((kw) => kw.trim().toLowerCase())
      .filter(Boolean);
    if (parsed.length > 0) {
      triggerKeywords = parsed;
    }
  }

  return {
    enabled,
    baseUrl,
    bridgeSecret,
    triggerKeywords,
    sendAll,
    dmBotEnabled,
    requireFollow,
    publicCityUrl,
  };
}

export function matchesAiOfficeTrigger(
  text: string,
  cfg: AiOfficeBridgeConfig
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (cfg.sendAll) return true;
  if (REF_CODE_RE.test(trimmed) || ALWAYS_ALLOWED_DIRECT_RE.test(trimmed)) {
    return true;
  }
  const lowered = trimmed.toLowerCase();
  return cfg.triggerKeywords.some((kw) => Boolean(kw) && lowered.includes(kw));
}

/** Определяет, должно ли входящее Direct-сообщение обрабатываться воронкой maydi City. */
export function isCityDirectTrigger(
  text: string,
  isReelOnly: boolean,
  cfg: AiOfficeBridgeConfig
): boolean {
  if (!cfg.enabled || !cfg.dmBotEnabled) return false;
  if (isReelOnly) return true;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (SALES_INTENT_RE.test(trimmed)) return false;
  if (trimmed.length <= 180 && REF_CODE_RE.test(trimmed)) return true;
  if (trimmed.length <= 100 && matchesAiOfficeTrigger(trimmed, cfg)) {
    return true;
  }
  return false;
}

export async function sendResidentToAiOffice(
  params: AiOfficeResidentPayload,
  opts?: {
    config?: AiOfficeBridgeConfig;
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    bypassTriggerCheck?: boolean;
  }
): Promise<{
  ok: boolean;
  status?: number;
  skipped?: boolean;
  error?: string;
  data?: AiOfficeResidentResponseData;
}> {
  const cfg = opts?.config ?? getAiOfficeBridgeConfig();
  if (!cfg.enabled || !cfg.baseUrl) {
    return { ok: true, skipped: true };
  }
  if (!opts?.bypassTriggerCheck && !matchesAiOfficeTrigger(params.text, cfg)) {
    return { ok: true, skipped: true };
  }

  const cleanUsername =
    params.username.trim().replace(/^@+/, "").slice(0, 64) || "guest";
  const rawAvatar = params.avatarUrl?.trim() || "";
  const safeAvatarUrl = rawAvatar.startsWith("https://")
    ? rawAvatar.slice(0, 1000)
    : undefined;
  const cleanIgUserId = params.igUserId?.trim().slice(0, 64) || undefined;

  const body: Record<string, string | boolean> = {
    username: cleanUsername,
    text: params.text.trim().slice(0, 500),
    source: params.source,
  };
  if (cleanIgUserId) {
    body.ig_user_id = cleanIgUserId;
  }
  if (safeAvatarUrl) {
    body.avatar_url = safeAvatarUrl;
  }
  if (typeof params.isFollower === "boolean") {
    body.is_follower = params.isFollower;
  }
  if (typeof params.forceConfirm === "boolean") {
    body.force_confirm = params.forceConfirm;
  }
  if (params.referralCode?.trim()) {
    body.referral_code = params.referralCode.trim().slice(0, 64);
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.bridgeSecret) {
    headers["X-Bridge-Secret"] = cfg.bridgeSecret;
  }

  const url = `${cfg.baseUrl}/api/integrations/instagram/resident`;
  const fetchFn = opts?.fetchFn ?? fetch;
  const timeoutMs = Math.max(500, opts?.timeoutMs ?? 3_500);

  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok) {
      const parsed = (await res.json().catch(() => null)) as AiOfficeResidentResponseData | null;
      if (parsed && parsed.resident) {
        return { ok: true, status: res.status, data: parsed };
      }
      return { ok: true, status: res.status };
    }

    const error = `HTTP ${res.status}`;
    await res.body?.cancel().catch(() => {});
    console.error("[ai-office-client] запрос отклонён", {
      status: res.status,
      source: params.source,
    });
    return { ok: false, status: res.status, error };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[ai-office-client] не удалось отправить жителя в ai-city-service", {
      error,
      source: params.source,
    });
    return { ok: false, error };
  }
}

export async function sendStoryGiftToAiOffice(
  params: {
    igUserId?: string;
    username: string;
    avatarUrl?: string;
    storyUrl?: string;
    isFollower?: boolean;
  },
  opts?: {
    config?: AiOfficeBridgeConfig;
    fetchFn?: typeof fetch;
    timeoutMs?: number;
  }
): Promise<{
  ok: boolean;
  status?: number;
  skipped?: boolean;
  error?: string;
  data?: AiOfficeStoryGiftData;
}> {
  const cfg = opts?.config ?? getAiOfficeBridgeConfig();
  if (!cfg.enabled || !cfg.baseUrl) {
    return { ok: true, skipped: true };
  }

  const cleanUsername =
    params.username.trim().replace(/^@+/, "").slice(0, 64) || "guest";
  const rawAvatar = params.avatarUrl?.trim() || "";
  const safeAvatarUrl = rawAvatar.startsWith("https://")
    ? rawAvatar.slice(0, 1000)
    : undefined;
  const rawStory = params.storyUrl?.trim() || "";
  const safeStoryUrl = rawStory.startsWith("https://")
    ? rawStory.slice(0, 1000)
    : undefined;
  const cleanIgUserId = params.igUserId?.trim().slice(0, 64) || undefined;

  const body: Record<string, string | boolean> = {
    username: cleanUsername,
    is_follower: Boolean(params.isFollower),
  };
  if (cleanIgUserId) body.ig_user_id = cleanIgUserId;
  if (safeAvatarUrl) body.avatar_url = safeAvatarUrl;
  if (safeStoryUrl) body.story_url = safeStoryUrl;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (cfg.bridgeSecret) {
    headers["X-Bridge-Secret"] = cfg.bridgeSecret;
  }

  const url = `${cfg.baseUrl}/api/integrations/instagram/story-gift`;
  const fetchFn = opts?.fetchFn ?? fetch;
  const timeoutMs = Math.max(500, opts?.timeoutMs ?? 4_000);

  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok) {
      const parsed = (await res.json().catch(() => null)) as AiOfficeStoryGiftData | null;
      return { ok: true, status: res.status, data: parsed ?? undefined };
    }

    const error = `HTTP ${res.status}`;
    await res.body?.cancel().catch(() => {});
    console.error("[ai-office-client] story-gift отклонён", { status: res.status });
    return { ok: false, status: res.status, error };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[ai-office-client] не удалось выдать подарок в ai-city-service", { error });
    return { ok: false, error };
  }
}
