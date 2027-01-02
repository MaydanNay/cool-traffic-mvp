import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import type { CrmActor } from "@/lib/crm-auth";
import { prisma } from "@/lib/prisma";
import {
  defaultTranscribeCallAudio,
  detectAudioMagicBytes,
  maskCallPiiForLlm,
  sanitizeDisplayFilename,
} from "@/lib/sales-call-audit-service";
import { AUDIO_ANALYSES_STORAGE_KEY } from "@/lib/workspace-modules";

// TODO(security): аудиофайлы обрабатываются строго в памяти и на диск не сохраняются.
// Если в будущем появится хранение оригиналов аудио, потребуется антивирусное
// сканирование, неисполняемый каталог вне web root и выдача файлов только после проверки прав.

export const MAX_AUDIO_ANALYSIS_BYTES = 10 * 1024 * 1024; // 10 МБ (под proxyClientMaxBodySize: 12mb)
export const MAX_AUDIO_TRANSCRIPT_CHARS = 40_000;
export const MIN_AUDIO_TRANSCRIPT_CHARS = 10;
export const MAX_CUSTOM_PROMPT_CHARS = 500;
export const MAX_STORED_ANALYSES = 50;
export const MAX_AUDIO_JSON_BYTES = 64 * 1024;

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 минут
const RATE_LIMIT_MAX_REQUESTS = 20;
const RATE_LIMIT_MAX_KEYS = 5_000;

export const AUDIO_ANALYSIS_MODES = [
  { id: "summary", label: "Резюме и договорённости" },
  { id: "tasks", label: "Задачи и сроки" },
  { id: "sales", label: "Разбор продажи" },
  { id: "custom", label: "Свой вопрос" },
] as const;

export type AudioAnalysisMode = (typeof AUDIO_ANALYSIS_MODES)[number]["id"];

const MODE_SET = new Set<string>(AUDIO_ANALYSIS_MODES.map((m) => m.id));

const ALLOWED_EXT_MAP = new Map<string, "mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac">([
  ["mp3", "mp3"],
  ["wav", "wav"],
  ["m4a", "m4a"],
  ["mp4", "m4a"],
  ["ogg", "ogg"],
  ["oga", "ogg"],
  ["opus", "ogg"],
  ["webm", "webm"],
  ["flac", "flac"],
]);

const CANONICAL_MIME_MAP: Record<
  "mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac",
  string
> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
};

export type AudioAnalysisTask = {
  title: string;
  owner: string | null;
  due: string | null;
};

export type AudioModeResult = {
  mode: AudioAnalysisMode;
  prompt: string | null;
  summary: string;
  highlights: string[];
  tasks: AudioAnalysisTask[];
  risks: string[];
  nextSteps: string[];
  answer: string | null;
  analyzedAt: string;
  source: "llm" | "fallback";
};

export type AudioAnalysisRecord = {
  id: string;
  workspaceId: string;
  title: string;
  filename: string;
  sourceKind: "audio" | "text";
  transcript: string;
  transcriptChars: number;
  createdAt: string;
  createdBy: string;
  analyses: Partial<Record<AudioAnalysisMode, AudioModeResult>>;
};

export type AudioValidationResult =
  | {
      ok: true;
      canonicalExt: "mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac";
      mimeType: string;
      safeDisplayName: string;
    }
  | { ok: false; status: number; error: string };

export type AudioTranscriberFn = (params: {
  buffer: Buffer;
  canonicalExt: string;
}) => Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }>;

export type AudioAnalyzerFn = (params: {
  maskedTranscript: string;
  mode: AudioAnalysisMode;
  customPrompt?: string | null;
}) => Promise<AudioModeResult>;

export type AudioServiceDeps = {
  transcribe?: AudioTranscriberFn;
  analyze?: AudioAnalyzerFn;
};

const SYSTEM_PROMPTS: Record<AudioAnalysisMode, string> = {
  summary:
    "Ты бизнес-ассистент. Разбери расшифровку голосового или встречи (рынок РК/СНГ). " +
    "Выдели главное резюме, ключевые тезисы/договорённости, возможные риски и следующие шаги.",
  tasks:
    "Ты проджект-менеджер. Извлеки из расшифровки все конкретные поручения и договорённости: " +
    "что сделать, кто ответственный (если назван), какой срок (если назван). Не придумывай задачи, которых нет в тексте.",
  sales:
    "Ты опытный РОП (рынок РК/СНГ, суммы в ₸). Разбери голосовое сообщение или разговор с клиентом: " +
    "суть запроса, ключевые потребности, возражения/риски потери сделки и конкретные рекомендации, что ответить дальше.",
  custom:
    "Ты внимательный аналитик. Ответь строго на вопрос пользователя, опираясь ТОЛЬКО на переданную расшифровку. " +
    "Не выдумывай факты. Если в записи нет ответа — прямо напиши об этом.",
};

function clipString(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\u0000/g, "").trim().slice(0, max);
}

function clipStringList(value: unknown, maxItems = 12, maxChars = 320): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    const text = clipString(item, maxChars);
    if (text) result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

function clipTasks(value: unknown, maxItems = 15): AudioAnalysisTask[] {
  if (!Array.isArray(value)) return [];
  const tasks: AudioAnalysisTask[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const title = clipString(rec.title, 260);
    if (!title) continue;
    const owner = clipString(rec.owner, 80) || null;
    const due = clipString(rec.due, 80) || null;
    tasks.push({ title, owner, due });
    if (tasks.length >= maxItems) break;
  }
  return tasks;
}

export function normalizeAudioAnalysisMode(raw: unknown): AudioAnalysisMode | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  return MODE_SET.has(trimmed) ? (trimmed as AudioAnalysisMode) : null;
}

/** Жёсткая валидация загруженного аудиофайла: размер, allow-list расширений и magic bytes. */
export function validateUploadedAudio(
  buffer: Buffer,
  rawFilename: string
): AudioValidationResult {
  if (!buffer.length) {
    return { ok: false, status: 400, error: "Аудиофайл пуст" };
  }
  if (buffer.length > MAX_AUDIO_ANALYSIS_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "Файл слишком большой. Максимальный размер — 10 МБ",
    };
  }

  const safeDisplayName = sanitizeDisplayFilename(rawFilename);
  const extRaw = safeDisplayName.split(".").pop()?.toLowerCase() || "";
  const expectedCanonical = ALLOWED_EXT_MAP.get(extRaw);
  if (!expectedCanonical) {
    return {
      ok: false,
      status: 400,
      error: "Неподдерживаемый формат. Разрешены: .ogg, .oga, .opus, .mp3, .wav, .m4a, .mp4, .webm, .flac",
    };
  }

  const detected = detectAudioMagicBytes(buffer);
  if (!detected) {
    return {
      ok: false,
      status: 400,
      error: "Содержимое файла не соответствует аудиоформату",
    };
  }
  if (detected !== expectedCanonical) {
    return {
      ok: false,
      status: 400,
      error: `Расширение .${extRaw} не совпадает с реальным форматом файла (${detected})`,
    };
  }

  return {
    ok: true,
    canonicalExt: detected,
    mimeType: CANONICAL_MIME_MAP[detected],
    safeDisplayName,
  };
}

// Скользящее окно rate-limit для защиты STT и LLM от перегрузки
const rateLimitBuckets = new Map<string, number[]>();

function pruneRateLimitBuckets(now: number) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  for (const [key, timestamps] of rateLimitBuckets) {
    const alive = timestamps.filter((ts) => ts > cutoff);
    if (alive.length === 0) rateLimitBuckets.delete(key);
    else if (alive.length !== timestamps.length) rateLimitBuckets.set(key, alive);
  }
  while (rateLimitBuckets.size > RATE_LIMIT_MAX_KEYS) {
    const oldest = rateLimitBuckets.keys().next().value;
    if (!oldest) break;
    rateLimitBuckets.delete(oldest);
  }
}

export function checkAudioAnalysisRateLimit(
  key: string,
  now = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  pruneRateLimitBuckets(now);
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const existing = (rateLimitBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (existing.length >= RATE_LIMIT_MAX_REQUESTS) {
    const oldestTs = existing[0] ?? now;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldestTs + RATE_LIMIT_WINDOW_MS - now) / 1000)
    );
    return { allowed: false, retryAfterSec };
  }
  existing.push(now);
  rateLimitBuckets.set(key, existing);
  return { allowed: true, retryAfterSec: 0 };
}

export function clearAudioAnalysisRateLimit() {
  rateLimitBuckets.clear();
}

function resolveLlmConfig(): { apiKey: string; url: string; model: string } | null {
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) {
    return {
      apiKey: openRouterKey,
      url: "https://openrouter.ai/api/v1/chat/completions",
      model:
        process.env.AUDIO_ANALYSIS_LLM_MODEL?.trim() ||
        process.env.OPENROUTER_MODEL?.trim() ||
        "openai/gpt-4o-mini",
    };
  }

  const openAiKey = process.env.OPENAI_API_KEY?.trim();
  if (openAiKey) {
    const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
      /\/$/,
      ""
    );
    return {
      apiKey: openAiKey,
      url: `${baseUrl}/chat/completions`,
      model: process.env.AUDIO_ANALYSIS_LLM_MODEL?.trim() || "gpt-4o-mini",
    };
  }

  return null;
}

/** Детерминированный запасной разбор, если LLM недоступна или не настроена. */
export function fallbackAnalyzeTranscript(params: {
  maskedTranscript: string;
  mode: AudioAnalysisMode;
  customPrompt?: string | null;
}): AudioModeResult {
  const sentences = params.maskedTranscript
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  const shortPreview = params.maskedTranscript.slice(0, 320).trim();
  const highlights = sentences.slice(0, 4).map((s) => s.slice(0, 240));
  const taskCandidates = sentences
    .filter((s) => /(нужно|надо|сделать|отправить|проверить|подготовить|до\s+\d|завтра|сегодня|понедельник|пятниц)/i.test(s))
    .slice(0, 5)
    .map((s) => ({ title: s.slice(0, 220), owner: null, due: null }));

  return {
    mode: params.mode,
    prompt: params.mode === "custom" ? clipString(params.customPrompt, MAX_CUSTOM_PROMPT_CHARS) || null : null,
    summary:
      "AI-разбор временно выполнен в базовом режиме (ключ LLM не настроен или модель не ответила). " +
      `Фрагмент записи: ${shortPreview}${params.maskedTranscript.length > 320 ? "…" : ""}`,
    highlights,
    tasks: params.mode === "tasks" ? taskCandidates : taskCandidates.slice(0, 3),
    risks: [],
    nextSteps: [],
    answer:
      params.mode === "custom"
        ? `Базовый режим: не удалось обратиться к AI-модели для ответа на вопрос «${clipString(params.customPrompt, 200)}». Используйте полную расшифровку ниже.`
        : null,
    analyzedAt: new Date().toISOString(),
    source: "fallback",
  };
}

function parseLlmJson(
  raw: string,
  fallback: AudioModeResult,
  mode: AudioAnalysisMode,
  customPrompt?: string | null
): AudioModeResult {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fallback;
  }
  const rec = parsed as Record<string, unknown>;
  const summary = clipString(rec.summary, 900) || fallback.summary;
  const answer =
    mode === "custom"
      ? clipString(rec.answer, 2400) || summary
      : clipString(rec.answer, 1200) || null;

  return {
    mode,
    prompt: mode === "custom" ? clipString(customPrompt, MAX_CUSTOM_PROMPT_CHARS) || null : null,
    summary,
    highlights: clipStringList(rec.highlights),
    tasks: clipTasks(rec.tasks),
    risks: clipStringList(rec.risks, 10, 280),
    nextSteps: clipStringList(rec.nextSteps, 10, 280),
    answer,
    analyzedAt: new Date().toISOString(),
    source: "llm",
  };
}

/** AI-анализ замаскированной расшифровки в одном из 4 режимов. */
export async function analyzeAudioTranscript(params: {
  maskedTranscript: string;
  mode: AudioAnalysisMode;
  customPrompt?: string | null;
}): Promise<AudioModeResult> {
  const fallback = fallbackAnalyzeTranscript(params);
  const cfg = resolveLlmConfig();
  if (!cfg) return fallback;

  const userPayload: Record<string, string> = {
    transcript: params.maskedTranscript.slice(0, 24_000),
  };
  if (params.mode === "custom" && params.customPrompt) {
    userPayload.question = clipString(params.customPrompt, MAX_CUSTOM_PROMPT_CHARS);
  }

  try {
    const res = await fetch(cfg.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.15,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              `${SYSTEM_PROMPTS[params.mode]}\n` +
              "Не выдумывай факты — опирайся только на переданный текст. Отвечай на русском языке (цитаты можно оставлять на языке оригинала). " +
              "Отвечай СТРОГО валидным JSON без markdown:\n" +
              "{\n" +
              '  "summary": "краткий вывод (2-5 предложений)",\n' +
              '  "answer": "подробный ответ на вопрос (для режима custom, иначе null)",\n' +
              '  "highlights": ["ключевой тезис или договорённость"],\n' +
              '  "tasks": [{"title": "задача", "owner": "имя или null", "due": "срок или null"}],\n' +
              '  "risks": ["риск, возражение или открытый вопрос"],\n' +
              '  "nextSteps": ["рекомендуемый следующий шаг"]\n' +
              "}",
          },
          {
            role: "user",
            content: JSON.stringify(userPayload),
          },
        ],
      }),
      signal: AbortSignal.timeout(35_000),
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fallback;
    }

    const data = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content || "";
    return content ? parseLlmJson(content, fallback, params.mode, params.customPrompt) : fallback;
  } catch {
    return fallback;
  }
}

type StoredPayload = {
  records: AudioAnalysisRecord[];
};

function parseStoredRecords(config: unknown, workspaceId: string): AudioAnalysisRecord[] {
  if (!config || typeof config !== "object" || Array.isArray(config)) return [];
  const raw = (config as Partial<StoredPayload>).records;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is AudioAnalysisRecord =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as AudioAnalysisRecord).id === "string" &&
      (item as AudioAnalysisRecord).workspaceId === workspaceId &&
      typeof (item as AudioAnalysisRecord).transcript === "string"
  );
}

type MutateResult<T> =
  | { records: AudioAnalysisRecord[]; result: T }
  | { skip: true; result: T };

/** Атомарно читает и обновляет список записей в короткой транзакции с блокировкой строки. */
async function mutateStoredRecords<T>(
  workspaceId: string,
  updater: (records: AudioAnalysisRecord[]) => MutateResult<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    if (typeof tx.$queryRaw === "function") {
      await tx.$queryRaw`SELECT 1 FROM "WorkspaceModule" WHERE "workspaceId" = ${workspaceId} AND "moduleKey" = ${AUDIO_ANALYSES_STORAGE_KEY} FOR UPDATE`;
    }
    const row = await tx.workspaceModule.findUnique({
      where: {
        workspaceId_moduleKey: {
          workspaceId,
          moduleKey: AUDIO_ANALYSES_STORAGE_KEY,
        },
      },
      select: { config: true },
    });
    const current = parseStoredRecords(row?.config, workspaceId);
    const outcome = updater(current);
    if ("skip" in outcome) {
      return outcome.result;
    }

    const trimmed = outcome.records.slice(0, MAX_STORED_ANALYSES);
    const payload: StoredPayload = { records: trimmed };
    await tx.workspaceModule.upsert({
      where: {
        workspaceId_moduleKey: {
          workspaceId,
          moduleKey: AUDIO_ANALYSES_STORAGE_KEY,
        },
      },
      create: {
        workspaceId,
        moduleKey: AUDIO_ANALYSES_STORAGE_KEY,
        enabled: true,
        config: payload as unknown as Prisma.InputJsonValue,
      },
      update: {
        enabled: true,
        config: payload as unknown as Prisma.InputJsonValue,
      },
    });
    return outcome.result;
  });
}

export async function listAudioAnalyses(workspaceId: string): Promise<AudioAnalysisRecord[]> {
  const row = await prisma.workspaceModule.findUnique({
    where: {
      workspaceId_moduleKey: {
        workspaceId,
        moduleKey: AUDIO_ANALYSES_STORAGE_KEY,
      },
    },
    select: { config: true },
  });
  return parseStoredRecords(row?.config, workspaceId);
}

function buildDefaultTitle(filename: string, transcript: string, now: Date): string {
  const cleanName = filename.replace(/\.[^.]+$/, "").trim();
  if (cleanName && cleanName !== "text-note") {
    return cleanName.slice(0, 90);
  }
  const snippet = transcript.replace(/\s+/g, " ").trim().slice(0, 48);
  if (snippet) return snippet;
  return `Запись от ${now.toLocaleDateString("ru-RU")}`;
}

export async function createAudioAnalysisForActor(
  actor: CrmActor,
  input: {
    title?: string | null;
    mode: AudioAnalysisMode;
    customPrompt?: string | null;
    audioBuffer?: Buffer | null;
    filename?: string | null;
    transcriptText?: string | null;
  },
  deps?: AudioServiceDeps
): Promise<{ ok: true; record: AudioAnalysisRecord } | { ok: false; status: number; error: string }> {
  if (actor.role === "viewer") {
    return { ok: false, status: 403, error: "Роль наблюдателя может только просматривать разборы" };
  }

  const prompt = clipString(input.customPrompt, MAX_CUSTOM_PROMPT_CHARS) || null;
  if (input.mode === "custom" && !prompt) {
    return { ok: false, status: 400, error: "Введите вопрос для режима «Свой вопрос»" };
  }

  let transcript = "";
  let sourceKind: "audio" | "text" = "text";
  let safeFilename = "text-note";

  if (input.audioBuffer && input.audioBuffer.length > 0) {
    const validation = validateUploadedAudio(input.audioBuffer, input.filename || "voice.ogg");
    if (!validation.ok) return validation;

    const transcribe = deps?.transcribe ?? defaultTranscribeCallAudio;
    const stt = await transcribe({
      buffer: input.audioBuffer,
      canonicalExt: validation.canonicalExt,
    });
    if (!stt.ok) {
      return { ok: false, status: stt.status, error: stt.error };
    }
    transcript = stt.text.trim();
    sourceKind = "audio";
    safeFilename = validation.safeDisplayName;
  } else if (input.transcriptText) {
    transcript = input.transcriptText.replace(/\u0000/g, "").trim();
  } else {
    return { ok: false, status: 400, error: "Загрузите аудиофайл или вставьте текст расшифровки" };
  }

  if (transcript.length < MIN_AUDIO_TRANSCRIPT_CHARS) {
    return {
      ok: false,
      status: 400,
      error: "Не удалось получить достаточно текста из записи (минимум 10 символов)",
    };
  }
  transcript = transcript.slice(0, MAX_AUDIO_TRANSCRIPT_CHARS);

  const maskedTranscript = maskCallPiiForLlm(transcript);
  const analyze = deps?.analyze ?? analyzeAudioTranscript;
  const result = await analyze({
    maskedTranscript,
    mode: input.mode,
    customPrompt: prompt,
  });

  const now = new Date();
  const cleanTitle =
    clipString(input.title, 120) || buildDefaultTitle(safeFilename, transcript, now);

  const record: AudioAnalysisRecord = {
    id: crypto.randomUUID(),
    workspaceId: actor.workspaceId,
    title: cleanTitle,
    filename: safeFilename,
    sourceKind,
    transcript,
    transcriptChars: transcript.length,
    createdAt: now.toISOString(),
    createdBy: actor.userId,
    analyses: {
      [input.mode]: result,
    },
  };

  await mutateStoredRecords(actor.workspaceId, (existing) => ({
    records: [record, ...existing],
    result: undefined,
  }));

  return { ok: true, record };
}

/** Повторный или дополнительный анализ уже расшифрованной записи без повторного STT. */
export async function runAdditionalAudioAnalysisForActor(
  actor: CrmActor,
  recordId: string,
  input: {
    mode: AudioAnalysisMode;
    customPrompt?: string | null;
  },
  deps?: AudioServiceDeps
): Promise<{ ok: true; record: AudioAnalysisRecord } | { ok: false; status: number; error: string }> {
  if (actor.role === "viewer") {
    return { ok: false, status: 403, error: "Роль наблюдателя может только просматривать разборы" };
  }

  const prompt = clipString(input.customPrompt, MAX_CUSTOM_PROMPT_CHARS) || null;
  if (input.mode === "custom" && !prompt) {
    return { ok: false, status: 400, error: "Введите вопрос для режима «Свой вопрос»" };
  }

  const initial = await listAudioAnalyses(actor.workspaceId);
  const current = initial.find((item) => item.id === recordId);
  if (!current) {
    return { ok: false, status: 404, error: "Запись не найдена" };
  }

  const maskedTranscript = maskCallPiiForLlm(current.transcript);
  const analyze = deps?.analyze ?? analyzeAudioTranscript;
  const result = await analyze({
    maskedTranscript,
    mode: input.mode,
    customPrompt: prompt,
  });

  return mutateStoredRecords<
    { ok: true; record: AudioAnalysisRecord } | { ok: false; status: number; error: string }
  >(actor.workspaceId, (existing) => {
    const idx = existing.findIndex((item) => item.id === recordId);
    if (idx === -1) {
      return {
        skip: true,
        result: { ok: false as const, status: 404, error: "Запись не найдена" },
      };
    }

    const fresh = existing[idx];
    const updated: AudioAnalysisRecord = {
      ...fresh,
      analyses: {
        ...fresh.analyses,
        [input.mode]: result,
      },
    };

    const next = [...existing];
    next[idx] = updated;
    return {
      records: next,
      result: { ok: true as const, record: updated },
    };
  });
}

export async function deleteAudioAnalysisForActor(
  actor: CrmActor,
  recordId: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (actor.role === "viewer") {
    return { ok: false, status: 403, error: "Роль наблюдателя не может удалять записи" };
  }

  return mutateStoredRecords<
    { ok: true } | { ok: false; status: number; error: string }
  >(actor.workspaceId, (existing) => {
    const filtered = existing.filter((item) => item.id !== recordId);
    if (filtered.length === existing.length) {
      return {
        skip: true,
        result: { ok: false as const, status: 404, error: "Запись не найдена" },
      };
    }
    return {
      records: filtered,
      result: { ok: true as const },
    };
  });
}
