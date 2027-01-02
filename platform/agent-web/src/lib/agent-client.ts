import { transcribeLocally } from "@/lib/local-transcribe";

// Must cover: rate wait (≤15s) + LLM queue (≤60s) + model call + small buffer.
const AGENT_TIMEOUT_MS = 180_000;
const AGENT_RETRY_DELAY_MS = 3_000;
const AGENT_RETRY_MAX_ATTEMPTS = 8;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isRetryableAgentStatus(status: number, data: { retryable?: unknown; disabled?: unknown }) {
  if (data.disabled) return false;
  // Only retry when agent explicitly marks retryable, or classic backpressure codes.
  if (status === 429) return true;
  if (status === 503) return data.retryable !== false;
  if (status === 502) return data.retryable === true;
  return data.retryable === true;
}

export type ChatAttachmentPayload = {
  name: string;
  mimeType: string;
  dataBase64: string;
  sourceRef?: string;
  source?: string;
};

export type AgentChannel =
  | "telegram"
  | "instagram"
  | "whatsapp"
  | "wazzup"
  | "threads"
  | "test"
  | "amocrm"
  | "bitrix24";

export type LlmProviderStatus = {
  openaiConfigured: boolean;
  anthropicConfigured: boolean;
};

function agentBaseConfig() {
  const agentUrl = (process.env.AGENT_URL || "http://localhost:3002").replace(/\/$/, "");
  const agentApiKey = process.env.AGENT_API_KEY || "";
  return { agentUrl, agentApiKey };
}

export async function fetchLlmProviderStatus(): Promise<LlmProviderStatus> {
  const { agentUrl, agentApiKey } = agentBaseConfig();
  if (!agentApiKey) {
    return { openaiConfigured: false, anthropicConfigured: false };
  }
  try {
    const response = await fetch(`${agentUrl}/api/providers`, {
      headers: { Authorization: `Bearer ${agentApiKey}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      return { openaiConfigured: false, anthropicConfigured: false };
    }
    const data = (await response.json().catch(() => ({}))) as Partial<LlmProviderStatus>;
    return {
      openaiConfigured: Boolean(data.openaiConfigured),
      anthropicConfigured: Boolean(data.anthropicConfigured),
    };
  } catch {
    return { openaiConfigured: false, anthropicConfigured: false };
  }
}

export type KeywordFilePayload = {
  name: string;
  mimeType: string;
  dataBase64: string;
};

export type AgentChatResult =
  | {
      ok: true;
      reply: string;
      suggestApply: boolean;
      model?: string;
      disabled?: boolean;
      conversationId?: string;
      /** Pending assistant row — confirm after channel send, abandon on HUMAN cancel. */
      assistantMessageId?: string;
      /** Keyword matched with empty payload — do not send anything. */
      silent?: boolean;
      keywordId?: string;
      keywordFile?: KeywordFilePayload;
      qualified?: boolean;
      qualificationReason?: string;
    }
  | {
      ok: false;
      status: number;
      error: string;
      reply?: string;
      disabled?: boolean;
      handoff?: boolean;
      conversationId?: string;
      assistantMessageId?: string;
      silent?: boolean;
    };

export type ReplyToPayload = {
  mid?: string;
  preview: string;
  role?: string;
  story?: boolean;
};

export async function callSalesConsultant(params: {
  message: string;
  userId: string;
  channel?: AgentChannel;
  platformUserId?: string;
  displayName?: string;
  /** Phone for CRM Lead (WhatsApp / Wazzup / shared contact). */
  contactPhone?: string;
  /** Username without @ for CRM Lead. */
  contactUsername?: string;
  /** Заявка CRM, которую уже завёл вебхук: агент дополняет её, а не создаёт свою. */
  leadId?: string;
  attachments?: ChatAttachmentPayload[];
  /** Admin test-chat only: reply even if Telegram channel toggle is off. */
  bypassDisabled?: boolean;
  /** Skip LLM and persist/return this fixed reply (e.g. Instagram Reels). */
  forcedReply?: string;
  /** Instagram (etc.) platform message id for later reply-to resolution. */
  platformMessageId?: string;
  /** User is replying to a prior message — shown in inbox + given to the LLM. */
  replyTo?: ReplyToPayload;
}): Promise<AgentChatResult> {
  const { agentUrl, agentApiKey } = agentBaseConfig();

  if (!agentApiKey) {
    return { ok: false, status: 503, error: "AGENT_API_KEY не настроен" };
  }

  const body = JSON.stringify({
    message: params.message,
    role: "sales",
    userId: params.userId,
    channel: params.channel || "telegram",
    platformUserId: params.platformUserId || undefined,
    displayName: params.displayName || undefined,
    contactPhone: params.contactPhone?.trim() || undefined,
    contactUsername: params.contactUsername?.trim().replace(/^@/, "") || undefined,
    leadId: params.leadId || undefined,
    attachments: params.attachments?.length ? params.attachments : undefined,
    bypassDisabled: params.bypassDisabled === true ? true : undefined,
    forcedReply: params.forcedReply?.trim() || undefined,
    platformMessageId: params.platformMessageId?.trim() || undefined,
    replyTo: params.replyTo || undefined,
  });

  type AgentChatJson = {
    reply?: string | null;
    suggestApply?: boolean;
    disabled?: boolean;
    error?: string;
    model?: string;
    handoff?: boolean;
    conversationId?: string;
    assistantMessageId?: string;
    silent?: boolean;
    retryable?: boolean;
    retryAfterMs?: number;
    keywordId?: string;
    qualified?: boolean;
    qualificationReason?: string;
    keywordFile?: {
      name?: string;
      mimeType?: string;
      dataBase64?: string;
    };
  };

  let response: Response | null = null;
  let data: AgentChatJson = {};
  let lastFetchError: unknown = null;

  for (let attempt = 1; attempt <= AGENT_RETRY_MAX_ATTEMPTS; attempt++) {
    try {
      response = await fetch(`${agentUrl}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${agentApiKey}`,
        },
        body,
        signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
      });
      lastFetchError = null;
    } catch (error) {
      // No retry on timeout/abort — in-flight agent work may still complete; retry would duplicate.
      lastFetchError = error;
      console.error("[agent-web/agent-client] fetch failed", error, { attempt });
      return {
        ok: false,
        status: 502,
        error: "Агент недоступен. Проверьте, что сервис agent запущен.",
      };
    }

    data = (await response.json().catch(() => ({}))) as AgentChatJson;

    if (response.ok) break;

    // Operator / disabled — do not retry.
    if (response.status === 409 || data.handoff || data.disabled) break;

    if (
      isRetryableAgentStatus(response.status, data) &&
      attempt < AGENT_RETRY_MAX_ATTEMPTS
    ) {
      const delay = Math.max(
        AGENT_RETRY_DELAY_MS,
        Math.min(Number(data.retryAfterMs) || AGENT_RETRY_DELAY_MS, 15_000)
      );
      console.warn("[agent-web/agent-client] retrying agent chat", {
        status: response.status,
        attempt,
        delay,
      });
      await sleep(delay);
      continue;
    }
    break;
  }

  if (!response) {
    console.error("[agent-web/agent-client] no response", lastFetchError);
    return {
      ok: false,
      status: 502,
      error: "Агент недоступен. Проверьте, что сервис agent запущен.",
    };
  }

  const assistantMessageId =
    typeof data.assistantMessageId === "string" && data.assistantMessageId.trim()
      ? data.assistantMessageId.trim()
      : undefined;

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: data.error || "Ошибка агента",
      reply: typeof data.reply === "string" ? data.reply : undefined,
      disabled: data.disabled,
      handoff: Boolean(data.handoff) || response.status === 409,
      conversationId: typeof data.conversationId === "string" ? data.conversationId : undefined,
      assistantMessageId,
      silent: Boolean(data.silent),
    };
  }

  const keywordId =
    typeof data.keywordId === "string" && data.keywordId.trim()
      ? data.keywordId.trim()
      : undefined;

  if (data.silent) {
    return {
      ok: true,
      reply: "",
      suggestApply: false,
      silent: true,
      conversationId: typeof data.conversationId === "string" ? data.conversationId : undefined,
      assistantMessageId,
      keywordId,
    };
  }

  const keywordFile =
    data.keywordFile &&
    typeof data.keywordFile.name === "string" &&
    data.keywordFile.name.trim() &&
    typeof data.keywordFile.dataBase64 === "string" &&
    data.keywordFile.dataBase64
      ? {
          name: data.keywordFile.name.trim().slice(0, 180),
          mimeType:
            typeof data.keywordFile.mimeType === "string" && data.keywordFile.mimeType.trim()
              ? data.keywordFile.mimeType.trim().slice(0, 120)
              : "application/octet-stream",
          dataBase64: data.keywordFile.dataBase64,
        }
      : undefined;

  const replyText = (data.reply || "").trim();
  return {
    ok: true,
    reply: replyText || (keywordFile ? "" : "Пустой ответ от агента"),
    suggestApply: Boolean(data.suggestApply),
    model: typeof data.model === "string" ? data.model : undefined,
    disabled: data.disabled,
    conversationId: typeof data.conversationId === "string" ? data.conversationId : undefined,
    assistantMessageId,
    keywordId,
    keywordFile,
    qualified: Boolean(data.qualified),
    qualificationReason:
      typeof data.qualificationReason === "string" && data.qualificationReason.trim()
        ? data.qualificationReason.trim().slice(0, 500)
        : undefined,
  };
}

/** Own speech recognition when configured, otherwise Whisper via agent service (OPENAI_API_KEY lives on agent). */
export async function transcribeAudioForAgent(params: {
  dataBase64: string;
  filename: string;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const local = await transcribeLocally(Buffer.from(params.dataBase64, "base64"), params.filename);
  if (local) return { ok: true, text: local };

  const { agentUrl, agentApiKey } = agentBaseConfig();
  if (!agentApiKey) {
    return { ok: false, error: "AGENT_API_KEY не настроен" };
  }
  try {
    const response = await fetch(`${agentUrl}/api/transcribe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agentApiKey}`,
      },
      body: JSON.stringify({
        dataBase64: params.dataBase64,
        filename: params.filename,
      }),
      signal: AbortSignal.timeout(AGENT_TIMEOUT_MS),
    });
    const data = (await response.json().catch(() => ({}))) as {
      text?: string;
      error?: string;
    };
    if (!response.ok || !data.text?.trim()) {
      return {
        ok: false,
        error: data.error || `Transcription failed (${response.status})`,
      };
    }
    return { ok: true, text: data.text.trim() };
  } catch (error) {
    console.error("[agent-web/agent-client] transcribe failed", error);
    return { ok: false, error: "Сервис транскрибации недоступен" };
  }
}

/** Confirm/abandon pending assistant delivery via agent (shared with TG bot). */
export async function setAssistantDelivery(params: {
  messageId: string;
  action: "confirm" | "abandon";
}): Promise<boolean> {
  const { agentUrl, agentApiKey } = agentBaseConfig();
  if (!agentApiKey || !params.messageId.trim()) return false;
  try {
    const response = await fetch(`${agentUrl}/api/conversations/assistant-delivery`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agentApiKey}`,
      },
      body: JSON.stringify({
        messageId: params.messageId.trim(),
        action: params.action,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    const data = (await response.json().catch(() => ({}))) as { ok?: unknown };
    // Agent returns HTTP 200 even when ok:false (already confirmed / missing) —
    // must read the body or fallbacks never run.
    if (!response.ok || data.ok !== true) {
      if (!response.ok) {
        console.error(
          "[agent-web/agent-client] assistant-delivery non-OK",
          response.status,
          params.action
        );
      }
      return false;
    }
    return true;
  } catch (error) {
    console.error("[agent-web/agent-client] assistant-delivery failed", error);
    return false;
  }
}

/** Clear agent RAM history so the next reply reloads from DB (operator turns included). */
export async function clearAgentConversationMemory(params: {
  userId: string;
  channel: AgentChannel;
}): Promise<boolean> {
  const { agentUrl, agentApiKey } = agentBaseConfig();
  if (!agentApiKey) return false;
  try {
    const response = await fetch(`${agentUrl}/api/conversations/clear-memory`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agentApiKey}`,
      },
      body: JSON.stringify({
        userId: params.userId,
        channel: params.channel,
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      console.error(
        "[agent-web/agent-client] clear-memory non-OK",
        response.status,
        params.channel,
        params.userId
      );
      return false;
    }
    return true;
  } catch (error) {
    console.error("[agent-web/agent-client] clear-memory failed", error);
    return false;
  }
}

export type AgentRagStatus = {
  readyDocs: number;
  indexedDocs: number;
  totalChunks: number;
  embeddedChunks: number;
  mode: "hybrid" | "fts" | "empty";
  embeddingModel: string;
  lastEmbeddingError: string | null;
};

export type AgentRagChunk = {
  id: string;
  documentId: string;
  chunkIndex: number;
  filename: string;
  heading: string | null;
  content: string;
  score: number;
  matchSource: "hybrid" | "fts" | "vector";
  similarity?: number;
  ftsRank?: number;
};

export type AgentRagReindexResponse = {
  ok: boolean;
  result: {
    indexedDocs: number;
    skippedDocs: number;
    totalChunks: number;
    embeddedChunks: number;
    embeddingError: string | null;
  };
  status: AgentRagStatus;
};

/**
 * Получает статус индекса RAG у core-агента.
 */
export async function getKnowledgeRagStatusFromAgent(): Promise<
  { ok: true; status: AgentRagStatus } | { ok: false; error: string; statusCode: number }
> {
  const { agentUrl, agentApiKey } = agentBaseConfig();
  if (!agentApiKey) {
    return { ok: false, error: "AGENT_API_KEY не задан", statusCode: 503 };
  }
  try {
    const response = await fetch(`${agentUrl}/api/rag/status`, {
      method: "GET",
      headers: { Authorization: `Bearer ${agentApiKey}` },
      signal: AbortSignal.timeout(10_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        error: typeof data?.error === "string" ? data.error : "Ошибка статуса RAG",
        statusCode: response.status,
      };
    }
    return { ok: true, status: data as AgentRagStatus };
  } catch (error) {
    console.error("[agent-web/agent-client] rag status failed", error);
    return { ok: false, error: "Агент недоступен", statusCode: 502 };
  }
}

/**
 * Запускает переиндексацию документов в KnowledgeChunk у core-агента.
 */
export async function reindexKnowledgeRagOnAgent(params?: {
  documentId?: string;
  force?: boolean;
}): Promise<
  { ok: true; data: AgentRagReindexResponse } | { ok: false; error: string; statusCode: number }
> {
  const { agentUrl, agentApiKey } = agentBaseConfig();
  if (!agentApiKey) {
    return { ok: false, error: "AGENT_API_KEY не задан", statusCode: 503 };
  }
  try {
    const response = await fetch(`${agentUrl}/api/rag/reindex`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agentApiKey}`,
      },
      body: JSON.stringify({
        ...(params?.documentId ? { documentId: params.documentId } : {}),
        ...(params?.force !== undefined ? { force: params.force } : {}),
      }),
      signal: AbortSignal.timeout(45_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        error: typeof data?.error === "string" ? data.error : "Ошибка переиндексации",
        statusCode: response.status,
      };
    }
    return { ok: true, data: data as AgentRagReindexResponse };
  } catch (error) {
    console.error("[agent-web/agent-client] rag reindex failed", error);
    return { ok: false, error: "Агент недоступен", statusCode: 502 };
  }
}

/**
 * Проверяет гибридный RAG-поиск у core-агента из админки.
 */
export async function searchKnowledgeRagOnAgent(params: {
  query: string;
  topK?: number;
}): Promise<
  | {
      ok: true;
      query: string;
      mode: "hybrid" | "fts" | "empty";
      chunks: AgentRagChunk[];
    }
  | { ok: false; error: string; statusCode: number }
> {
  const { agentUrl, agentApiKey } = agentBaseConfig();
  if (!agentApiKey) {
    return { ok: false, error: "AGENT_API_KEY не задан", statusCode: 503 };
  }
  try {
    const response = await fetch(`${agentUrl}/api/rag/search`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agentApiKey}`,
      },
      body: JSON.stringify({
        query: params.query,
        ...(params.topK ? { topK: params.topK } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        ok: false,
        error: typeof data?.error === "string" ? data.error : "Ошибка RAG-поиска",
        statusCode: response.status,
      };
    }
    return {
      ok: true,
      query: typeof data?.query === "string" ? data.query : params.query,
      mode: data?.mode === "hybrid" || data?.mode === "fts" ? data.mode : "empty",
      chunks: Array.isArray(data?.chunks) ? (data.chunks as AgentRagChunk[]) : [],
    };
  } catch (error) {
    console.error("[agent-web/agent-client] rag search failed", error);
    return { ok: false, error: "Агент недоступен", statusCode: 502 };
  }
}
