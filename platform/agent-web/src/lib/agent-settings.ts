import {
  AGENT_SETTINGS_ID,
  DEFAULT_INBOUND_IDLE_SEC,
  DEFAULT_INBOUND_MAX_WAIT_SEC,
  DEFAULT_MANAGER_NAME,
  DEFAULT_SALES_KNOWLEDGE,
  DEFAULT_WELCOME_MESSAGE,
  snapInboundIdleSec,
  MAX_INBOUND_MAX_WAIT_SEC,
  MAX_KNOWLEDGE_CHARS,
  MAX_MANAGER_NAME_CHARS,
  MAX_PROMPT_BASE_CHARS,
  MAX_WELCOME_CHARS,
} from "@/lib/agent-settings-defaults";
import { DEFAULT_LLM_MODEL, normalizeLlmModel, type LlmModelId } from "@/lib/llm-models";
import { applyMetaCredsFromSettings } from "@/lib/meta-channel-creds";
import { DEFAULT_PROMPT_BASE } from "@/lib/sales-prompt";
import { prisma } from "@/lib/prisma";

export type AgentSettingsDTO = {
  salesEnabled: boolean;
  instagramEnabled: boolean;
  instagramDirectEnabled: boolean;
  instagramCommentsEnabled: boolean;
  whatsappEnabled: boolean;
  wazzupEnabled: boolean;
  threadsEnabled: boolean;
  llmModel: LlmModelId;
  promptBase: string;
  knowledgeBase: string;
  extraInstructions: string;
  welcomeMessage: string;
  managerName: string;
  /** Seconds — UI-facing; persisted as inboundIdleMs. */
  inboundIdleSec: number;
  /** Seconds — UI-facing; persisted as inboundMaxWaitMs. */
  inboundMaxWaitSec: number;
  updatedAt: string;
};

function secToMs(sec: number): number {
  return Math.round(sec * 1000);
}

function msToSec(ms: number, fallbackSec: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return fallbackSec;
  return Math.max(1, Math.round(ms / 1000));
}

export async function getOrCreateAgentSettings() {
  const row = await prisma.agentSettings.upsert({
    where: { id: AGENT_SETTINGS_ID },
    create: {
      id: AGENT_SETTINGS_ID,
      salesEnabled: true,
      instagramEnabled: false,
      instagramDirectEnabled: true,
      instagramCommentsEnabled: false,
      whatsappEnabled: false,
      wazzupEnabled: false,
      threadsEnabled: false,
      llmModel: DEFAULT_LLM_MODEL,
      promptBase: DEFAULT_PROMPT_BASE,
      knowledgeBase: DEFAULT_SALES_KNOWLEDGE,
      extraInstructions: null,
      welcomeMessage: DEFAULT_WELCOME_MESSAGE,
      managerName: DEFAULT_MANAGER_NAME,
      inboundIdleMs: secToMs(DEFAULT_INBOUND_IDLE_SEC),
      inboundMaxWaitMs: secToMs(DEFAULT_INBOUND_MAX_WAIT_SEC),
    },
    update: {},
  }).catch((error: unknown) => {
    // Страница открывает настройки и каналы одновременно: строку мог создать соседний запрос
    if ((error as { code?: string } | null)?.code !== "P2002") throw error;
    return prisma.agentSettings.findUniqueOrThrow({ where: { id: AGENT_SETTINGS_ID } });
  });
  applyMetaCredsFromSettings(row);
  return row;
}

export function toAgentSettingsDTO(row: {
  salesEnabled: boolean;
  instagramEnabled: boolean;
  instagramDirectEnabled?: boolean | null;
  instagramCommentsEnabled?: boolean | null;
  whatsappEnabled: boolean;
  wazzupEnabled: boolean;
  threadsEnabled: boolean;
  llmModel: string;
  promptBase: string | null;
  knowledgeBase: string;
  extraInstructions: string | null;
  welcomeMessage: string | null;
  managerName?: string | null;
  inboundIdleMs?: number | null;
  inboundMaxWaitMs?: number | null;
  updatedAt: Date;
}): AgentSettingsDTO {
  return {
    salesEnabled: row.salesEnabled,
    instagramEnabled: row.instagramEnabled,
    // Defaults preserve prior behaviour if columns are missing mid-migrate.
    instagramDirectEnabled: row.instagramDirectEnabled !== false,
    instagramCommentsEnabled: Boolean(row.instagramCommentsEnabled),
    whatsappEnabled: row.whatsappEnabled,
    wazzupEnabled: row.wazzupEnabled,
    threadsEnabled: row.threadsEnabled,
    llmModel: normalizeLlmModel(row.llmModel),
    // Empty role text is allowed; agent runtime falls back to DEFAULT_PROMPT_BASE.
    promptBase: row.promptBase?.trim() ?? "",
    knowledgeBase: row.knowledgeBase,
    extraInstructions: row.extraInstructions ?? "",
    welcomeMessage: row.welcomeMessage ?? DEFAULT_WELCOME_MESSAGE,
    managerName: row.managerName?.trim() || DEFAULT_MANAGER_NAME,
    inboundIdleSec: snapInboundIdleSec(
      msToSec(row.inboundIdleMs ?? 0, DEFAULT_INBOUND_IDLE_SEC)
    ),
    inboundMaxWaitSec: msToSec(row.inboundMaxWaitMs ?? 0, DEFAULT_INBOUND_MAX_WAIT_SEC),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type ParsedAgentSettingsInput =
  | {
      ok: true;
      data: {
        salesEnabled: boolean;
        instagramEnabled: boolean;
        instagramDirectEnabled: boolean;
        instagramCommentsEnabled: boolean;
        whatsappEnabled: boolean;
        wazzupEnabled: boolean;
        threadsEnabled: boolean;
        llmModel: LlmModelId;
        promptBase: string;
        /** Omitted when editing prompt/channels without touching knowledge card. */
        knowledgeBase?: string;
        extraInstructions: string | null;
        welcomeMessage: string | null;
        managerName: string | null;
        inboundIdleMs: number;
        inboundMaxWaitMs: number;
      };
    }
  | { ok: false; error: string };

function parsePositiveInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    if (Number.isFinite(n)) return Math.round(n);
  }
  return null;
}

export function parseAgentSettingsInput(body: unknown): ParsedAgentSettingsInput {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Некорректный JSON" };
  }

  const record = body as Record<string, unknown>;

  if (typeof record.salesEnabled !== "boolean") {
    return { ok: false, error: "salesEnabled должен быть boolean" };
  }
  if (typeof record.instagramEnabled !== "boolean") {
    return { ok: false, error: "instagramEnabled должен быть boolean" };
  }
  // Optional for older clients; default direct=on, comments=off.
  const instagramDirectEnabled =
    typeof record.instagramDirectEnabled === "boolean"
      ? record.instagramDirectEnabled
      : true;
  const instagramCommentsEnabled =
    typeof record.instagramCommentsEnabled === "boolean"
      ? record.instagramCommentsEnabled
      : false;
  if (typeof record.whatsappEnabled !== "boolean") {
    return { ok: false, error: "whatsappEnabled должен быть boolean" };
  }
  if (typeof record.wazzupEnabled !== "boolean") {
    return { ok: false, error: "wazzupEnabled должен быть boolean" };
  }
  if (typeof record.threadsEnabled !== "boolean") {
    return { ok: false, error: "threadsEnabled должен быть boolean" };
  }

  const llmModel = normalizeLlmModel(record.llmModel);
  if (typeof record.llmModel !== "string" || llmModel !== record.llmModel) {
    return { ok: false, error: "Неизвестная модель LLM" };
  }

  if (typeof record.promptBase !== "string") {
    return { ok: false, error: "promptBase должен быть строкой" };
  }

  // extraInstructions deprecated — accept string or omit; always clear on save.
  if (
    record.extraInstructions != null &&
    typeof record.extraInstructions !== "string"
  ) {
    return { ok: false, error: "extraInstructions должен быть строкой" };
  }

  if (typeof record.welcomeMessage !== "string") {
    return { ok: false, error: "welcomeMessage должен быть строкой" };
  }

  if (typeof record.managerName !== "string") {
    return { ok: false, error: "managerName должен быть строкой" };
  }

  // Empty promptBase is allowed — runtime falls back to DEFAULT_PROMPT_BASE.
  const promptBase = record.promptBase.trim();
  if (promptBase.length > MAX_PROMPT_BASE_CHARS) {
    return {
      ok: false,
      error: `Описание роли слишком длинное (макс. ${MAX_PROMPT_BASE_CHARS})`,
    };
  }

  let knowledgeBase: string | undefined;
  if (record.knowledgeBase !== undefined) {
    if (typeof record.knowledgeBase !== "string") {
      return { ok: false, error: "knowledgeBase должен быть строкой" };
    }
    const kb = record.knowledgeBase.trim();
    if (kb.length > MAX_KNOWLEDGE_CHARS) {
      return { ok: false, error: `База знаний слишком длинная (макс. ${MAX_KNOWLEDGE_CHARS})` };
    }
    knowledgeBase = kb;
  }

  const welcomeTrimmed = record.welcomeMessage.trim();
  if (!welcomeTrimmed) {
    return { ok: false, error: "Приветствие не может быть пустым" };
  }
  if (welcomeTrimmed.length > MAX_WELCOME_CHARS) {
    return {
      ok: false,
      error: `Приветствие слишком длинное (макс. ${MAX_WELCOME_CHARS})`,
    };
  }

  const managerTrimmed = record.managerName.trim();
  if (managerTrimmed.length > MAX_MANAGER_NAME_CHARS) {
    return {
      ok: false,
      error: `Имя менеджера слишком длинное (макс. ${MAX_MANAGER_NAME_CHARS})`,
    };
  }

  // UI sends seconds; also accept ms fields if present. Snap to dropdown options.
  let idleRaw = parsePositiveInt(record.inboundIdleSec);
  if (idleRaw == null && record.inboundIdleMs != null) {
    const idleMs = parsePositiveInt(record.inboundIdleMs);
    idleRaw = idleMs != null ? msToSec(idleMs, DEFAULT_INBOUND_IDLE_SEC) : null;
  }
  const idleSec = snapInboundIdleSec(idleRaw ?? DEFAULT_INBOUND_IDLE_SEC);

  let maxWaitSec = parsePositiveInt(record.inboundMaxWaitSec);
  if (maxWaitSec == null && record.inboundMaxWaitMs != null) {
    const maxMs = parsePositiveInt(record.inboundMaxWaitMs);
    maxWaitSec = maxMs != null ? msToSec(maxMs, DEFAULT_INBOUND_MAX_WAIT_SEC) : null;
  }
  if (maxWaitSec == null) {
    maxWaitSec = Math.max(DEFAULT_INBOUND_MAX_WAIT_SEC, Math.round(idleSec * 2.5));
  }
  if (maxWaitSec < idleSec) {
    return { ok: false, error: "Макс. ожидание не может быть меньше паузы объединения" };
  }
  if (maxWaitSec > MAX_INBOUND_MAX_WAIT_SEC) {
    return {
      ok: false,
      error: `Макс. ожидание не больше ${MAX_INBOUND_MAX_WAIT_SEC} сек`,
    };
  }

  return {
    ok: true,
    data: {
      salesEnabled: record.salesEnabled,
      instagramEnabled: record.instagramEnabled,
      instagramDirectEnabled,
      instagramCommentsEnabled,
      whatsappEnabled: record.whatsappEnabled,
      wazzupEnabled: record.wazzupEnabled,
      threadsEnabled: record.threadsEnabled,
      llmModel,
      promptBase,
      ...(knowledgeBase !== undefined ? { knowledgeBase } : {}),
      extraInstructions: null,
      welcomeMessage: welcomeTrimmed,
      managerName: managerTrimmed || null,
      inboundIdleMs: secToMs(idleSec),
      inboundMaxWaitMs: secToMs(maxWaitSec),
    },
  };
}
