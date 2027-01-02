import crypto from "node:crypto";
import path from "node:path";
import type { CrmActor } from "@/lib/crm-auth";
import { transcribeAudioForAgent } from "@/lib/agent-client";
import { prisma } from "@/lib/prisma";

// TODO(security): аудиофайлы обрабатываются только в памяти и не сохраняются на диск.
// При добавлении постоянного файлового хранилища потребуется антивирусное сканирование
// и сохранение вне web root (с неисполняемыми правами и выдачей только авторизованным пользователям).

export const MAX_CALL_AUDIO_BYTES = 10 * 1024 * 1024; // 10 МБ (под proxyClientMaxBodySize: 12mb)
export const MIN_TRANSCRIPT_CHARS = 20;
export const MAX_TRANSCRIPT_CHARS = 30_000;
const MAX_LIST_CALLS = 50;

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 минут
const RATE_LIMIT_MAX_REQUESTS = 15;
const RATE_LIMIT_MAX_KEYS = 5_000;

export const CALL_CHECKLIST_PRESETS = [
  { id: "standard", label: "Стандарт продаж" },
  { id: "clinic", label: "Клиника / стоматология" },
  { id: "b2b", label: "B2B / услуги" },
  { id: "online_school", label: "Онлайн-школа / курсы" },
] as const;

export type CallChecklistPresetId = (typeof CALL_CHECKLIST_PRESETS)[number]["id"];

const PRESET_IDS = new Set<string>(CALL_CHECKLIST_PRESETS.map((p) => p.id));

export const CALL_CHECKLIST_ITEMS = [
  { key: "greeting", label: "Приветствие и перехват инициативы" },
  { key: "needs", label: "Выявление потребности" },
  { key: "value_before_price", label: "Презентация ценности до цены" },
  { key: "objections", label: "Отработка возражений и «подумаю»" },
  { key: "next_step", label: "Фиксация следующего шага и срока" },
  { key: "tone", label: "Вежливость, уверенность и темп" },
  { key: "crm_capture", label: "Договорённости и фиксация контакта" },
] as const;

export type CallChecklistKey = (typeof CALL_CHECKLIST_ITEMS)[number]["key"];

export type CallDialogueTurn = {
  speaker: "manager" | "client";
  text: string;
};

export type CallChecklistItem = {
  key: CallChecklistKey;
  label: string;
  status: "ok" | "risk" | "missing";
  score: number;
  comment: string;
};

export type CallMistakeItem = {
  quote: string;
  why: string;
  betterReply: string;
};

export type CallEvaluationResult = {
  dialogue: CallDialogueTurn[];
  score: number;
  isLostOpportunity: boolean;
  checklist: CallChecklistItem[];
  mistakes: CallMistakeItem[];
  missedObjections: string[];
  summary: string;
  recommendations: string[];
};

export type CallAuditManagerStats = {
  managerKey: string;
  managerId: string | null;
  managerName: string;
  callsCount: number;
  avgScore: number;
  lostCount: number;
  estimatedLossKzt: number;
};

export type CallAuditSummary = {
  totalCalls: number;
  avgScore: number;
  lostCount: number;
  estimatedLossKzt: number;
  topIssues: Array<{ issue: string; count: number }>;
  managers: CallAuditManagerStats[];
};

export type CallAudioValidationResult =
  | {
      ok: true;
      canonicalExt: "mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac";
      mimeType: string;
      safeDisplayName: string;
    }
  | { ok: false; status: number; error: string };

export type CallTranscriberFn = (params: {
  buffer: Buffer;
  canonicalExt: string;
}) => Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }>;

export type CallEvaluatorFn = (params: {
  maskedTranscript: string;
  preset: CallChecklistPresetId;
}) => Promise<CallEvaluationResult>;

export const DEMO_CALL_TRANSCRIPT_SAMPLE = `Клиент: Алло, здравствуйте! Я оставляла заявку по имплантации зубов, подскажите сколько стоит?
Менеджер: Здравствуйте. Имплантация от 250 тысяч тенге.
Клиент: Ого, а почему так дорого? Я видела в другой клинике дешевле.
Менеджер: Ну, у нас импланты качественные просто, корейские и швейцарские. Поэтому такая цена.
Клиент: Понятно... Ну я подумаю тогда, с мужем посоветуюсь.
Менеджер: Хорошо, думайте. Если надумаете — звоните по этому номеру.
Клиент: Угу, до свидания.
Менеджер: До свидания.`;

const ALLOWED_EXT_MAP = new Map<string, "mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac">([
  ["mp3", "mp3"],
  ["wav", "wav"],
  ["m4a", "m4a"],
  ["mp4", "m4a"],
  ["ogg", "ogg"],
  ["oga", "ogg"],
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

/** Безопасная очистка отображаемого имени файла от path traversal и управляющих символов. */
export function sanitizeDisplayFilename(raw: string): string {
  const normalized = (raw || "").replace(/\\/g, "/");
  const base = path.basename(normalized).replace(/[\u0000-\u001F\u007F]/g, "").trim();
  const sliced = base.slice(0, 140);
  if (!sliced || sliced === "." || sliced === "..") {
    return "call-audio.mp3";
  }
  return sliced;
}

/** Генерирует непредсказуемое безопасное имя файла для передачи во внешний STT. */
export function buildWhisperSafeFilename(canonicalExt: string): string {
  const safeExt = ALLOWED_EXT_MAP.get(canonicalExt.toLowerCase()) || "mp3";
  return `${crypto.randomUUID()}.${safeExt}`;
}

/** Определяет формат аудио по magic bytes (без доверия к расширению и Content-Type). */
export function detectAudioMagicBytes(
  buffer: Buffer
): "mp3" | "wav" | "m4a" | "ogg" | "webm" | "flac" | null {
  if (buffer.length < 4) return null;

  // WAV: RIFF....WAVE
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WAVE"
  ) {
    return "wav";
  }

  // OGG: OggS
  if (buffer.subarray(0, 4).toString("ascii") === "OggS") {
    return "ogg";
  }

  // FLAC: fLaC
  if (buffer.subarray(0, 4).toString("ascii") === "fLaC") {
    return "flac";
  }

  // WebM / Matroska: 1A 45 DF A3
  if (
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3
  ) {
    return "webm";
  }

  // MP4 / M4A: ....ftyp
  if (buffer.length >= 8 && buffer.subarray(4, 8).toString("ascii") === "ftyp") {
    return "m4a";
  }

  // MP3 с тегом ID3v2
  if (buffer.subarray(0, 3).toString("ascii") === "ID3") {
    return "mp3";
  }

  // MP3 без ID3: допускаем нулевой паддинг в первых 64 байтах и валидный MPEG frame sync
  const limit = Math.min(buffer.length - 3, 64);
  for (let i = 0; i <= limit; i += 1) {
    if (
      buffer[i] === 0xff &&
      (buffer[i + 1] & 0xe0) === 0xe0 &&
      (buffer[i + 1] & 0x06) !== 0x00 &&
      (buffer[i + 2] & 0xf0) !== 0xf0
    ) {
      return "mp3";
    }
    if (buffer[i] !== 0x00) break;
  }

  return null;
}

/** Жёсткая проверка загруженного аудиофайла: размер, allow-list расширений и совпадение magic bytes. */
export function validateCallAudioFile(
  buffer: Buffer,
  rawFilename: string
): CallAudioValidationResult {
  if (!buffer.length) {
    return { ok: false, status: 400, error: "Аудиофайл пуст" };
  }
  if (buffer.length > MAX_CALL_AUDIO_BYTES) {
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
      error: "Неподдерживаемый формат. Разрешены: .mp3, .wav, .m4a, .mp4, .ogg, .oga, .webm, .flac",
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

export function normalizeChecklistPreset(raw: unknown): CallChecklistPresetId {
  if (typeof raw === "string" && PRESET_IDS.has(raw.trim())) {
    return raw.trim() as CallChecklistPresetId;
  }
  return "standard";
}

function getPresetLabel(preset: CallChecklistPresetId): string {
  return CALL_CHECKLIST_PRESETS.find((p) => p.id === preset)?.label || "Стандарт продаж";
}

/**
 * Аккуратное маскирование PII в расшифровках звонков перед отправкой во внешнюю LLM:
 * скрывает email и номера телефонов, но сохраняет крупные суммы сделок в валюте (например, «15 000 000 ₸»).
 */
export function maskCallPiiForLlm(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]")
    .replace(
      /(?:\+?\d[\d\s\-()]{6,16}\d)(\s*(?:₸|₽|\$|тенге|тг\.?|руб\.?|usd|eur|kzt)(?![a-zA-Zа-яА-ЯёЁ0-9]))?/gi,
      (match, currency) => {
        if (currency) return match;
        return "[PHONE]";
      }
    );
}

function extractHost(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  try {
    return new URL(value.trim()).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Проверка same-origin (CSRF-защита) для state-changing запросов, авторизованных через cookie.
 * Согласована с src/proxy.ts: проверяет Sec-Fetch-Site, Origin и Referer, а также учитывает
 * AGENT_PUBLIC_URL / AGENT_WEB_PUBLIC_URL. Межсервисные вызовы с Authorization: Bearer не подвержены CSRF.
 */
export function verifyCookieRequestOrigin(
  request: Request
): { ok: true } | { ok: false; status: number; error: string } {
  const authHeader = request.headers.get("authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    return { ok: true };
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return { ok: false, status: 403, error: "Межсайтовый запрос отклонён (CSRF)" };
  }

  const rawOrigin = request.headers.get("origin")?.trim() || null;
  if (rawOrigin === "null") {
    return { ok: false, status: 403, error: "Запрос с пустым Origin запрещён (CSRF)" };
  }

  const sourceHeader = rawOrigin ?? request.headers.get("referer")?.trim() ?? null;
  if (!sourceHeader) {
    return { ok: true };
  }

  const sourceHost = extractHost(sourceHeader);
  if (!sourceHost) {
    return { ok: false, status: 403, error: "Некорректный заголовок Origin/Referer" };
  }

  const allowedHosts = new Set<string>();
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim().toLowerCase();
  const host = request.headers.get("host")?.trim().toLowerCase();
  if (forwardedHost) allowedHosts.add(forwardedHost);
  if (host) allowedHosts.add(host);
  for (const configured of [process.env.AGENT_PUBLIC_URL, process.env.AGENT_WEB_PUBLIC_URL]) {
    const h = extractHost(configured);
    if (h) allowedHosts.add(h);
  }

  if (allowedHosts.size > 0 && !allowedHosts.has(sourceHost)) {
    return { ok: false, status: 403, error: "Запрос с другого домена запрещён (CSRF)" };
  }

  return { ok: true };
}

// Скользящее окно rate-limit для защиты STT/LLM от перегрузки
const rateLimitBuckets = new Map<string, number[]>();

function pruneRateLimitBuckets(now: number) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  for (const [key, timestamps] of rateLimitBuckets) {
    const alive = timestamps.filter((ts) => ts > cutoff);
    if (alive.length === 0) {
      rateLimitBuckets.delete(key);
    } else if (alive.length !== timestamps.length) {
      rateLimitBuckets.set(key, alive);
    }
  }
  while (rateLimitBuckets.size > RATE_LIMIT_MAX_KEYS) {
    const oldest = rateLimitBuckets.keys().next().value;
    if (!oldest) break;
    rateLimitBuckets.delete(oldest);
  }
}

export function checkCallAuditRateLimit(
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

export function clearCallAuditRateLimit() {
  rateLimitBuckets.clear();
}

/** Расшифровка аудио через сервис agent (Whisper), с безопасным fallback напрямую в OpenAI при отсутствии AGENT_API_KEY. */
export async function defaultTranscribeCallAudio(params: {
  buffer: Buffer;
  canonicalExt: string;
}): Promise<{ ok: true; text: string } | { ok: false; status: number; error: string }> {
  const safeName = buildWhisperSafeFilename(params.canonicalExt);
  const agentRes = await transcribeAudioForAgent({
    dataBase64: params.buffer.toString("base64"),
    filename: safeName,
  });
  if (agentRes.ok) {
    return { ok: true, text: agentRes.text };
  }

  const openAiKey = process.env.OPENAI_API_KEY?.trim();
  const isMissingAgentKey = /AGENT_API_KEY/i.test(agentRes.error);
  if (!openAiKey || !isMissingAgentKey) {
    if (/(busy|503|недоступен)/i.test(agentRes.error)) {
      return {
        ok: false,
        status: 503,
        error: "Сервис распознавания речи сейчас занят, повторите через несколько секунд",
      };
    }
    return {
      ok: false,
      status: 502,
      error: agentRes.error || "Не удалось расшифровать аудиозапись",
    };
  }

  const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
    /\/$/,
    ""
  );
  const form = new FormData();
  form.append("model", "whisper-1");
  form.append("language", "ru");
  form.append("response_format", "text");
  form.append("file", new Blob([new Uint8Array(params.buffer)]), safeName);

  try {
    const res = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${openAiKey}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, status: 502, error: "Сервис распознавания речи вернул ошибку" };
    }
    const text = (await res.text()).trim();
    if (!text) {
      return { ok: false, status: 422, error: "Речь в записи не распознана" };
    }
    return { ok: true, text };
  } catch {
    return { ok: false, status: 504, error: "Сервис распознавания речи недоступен" };
  }
}

function splitDialogueFallback(maskedTranscript: string): CallDialogueTurn[] {
  const lines = maskedTranscript
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const turns: CallDialogueTurn[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const mManager = line.match(/^(?:менеджер|оператор|сотрудник|консультант|продавец)\s*:\s*(.+)$/i);
    if (mManager) {
      turns.push({ speaker: "manager", text: mManager[1].trim().slice(0, 1000) });
      continue;
    }
    const mClient = line.match(/^(?:клиент|покупатель|заказчик|абонент)\s*:\s*(.+)$/i);
    if (mClient) {
      turns.push({ speaker: "client", text: mClient[1].trim().slice(0, 1000) });
      continue;
    }
    turns.push({
      speaker: i % 2 === 0 ? "manager" : "client",
      text: line.slice(0, 1000),
    });
  }

  return turns.slice(0, 80);
}

/** Детерминированный разбор звонка (используется при отсутствии или сбое LLM). */
export function fallbackEvaluateCall(
  maskedTranscript: string,
  preset: CallChecklistPresetId = "standard"
): CallEvaluationResult {
  const dialogue = splitDialogueFallback(maskedTranscript);
  const managerText = dialogue
    .filter((t) => t.speaker === "manager")
    .map((t) => t.text)
    .join(" ");
  const clientText = dialogue
    .filter((t) => t.speaker === "client")
    .map((t) => t.text)
    .join(" ");
  const fullLower = maskedTranscript.toLowerCase();
  const mgrLower = managerText.toLowerCase();
  const cliLower = clientText.toLowerCase();

  const hasGreeting = /(здравств|добрый день|доброе утро|добрый вечер|привет)/i.test(mgrLower);
  const hasNeeds = /(подскажите|расскажите|какой|какая|какие|что вас интересует|для чего|какая задача|удобно|опыт|ситуаци|\?)/i.test(
    mgrLower
  );
  const mentionedPrice = /(тыс|₸|тенге|руб|цена|стоимост|тариф|стоит)/i.test(mgrLower);
  const hasValue = /(гарант|результат|под ключ|включает|входит|диагностик|кейс|срок|преимущ|врач|опыт)/i.test(
    mgrLower
  );
  const clientObjected = /(дорого|подумаю|посоветуюсь|дешевле|не уверен|позже|дороговато)/i.test(
    cliLower || fullLower
  );
  const handledObjection =
    clientObjected &&
    /(сравн|что входит|рассроч|вариант|давайте проверим|почему именно|что для вас важн|консультац)/i.test(
      mgrLower
    );
  const hasNextStep = /(запиш|перезвон|отправлю в whatsapp|пришлю|встреч|консультац|завтра в|сегодня в|давайте в|напомн)/i.test(
    mgrLower
  );
  const hasRude = /(если надумаете|сами звоните|просто|короче|ну вот|не знаю|без понятия)/i.test(
    mgrLower
  );
  const hasCrmCapture = /(whatsapp|ватсап|телеграм|номер|почт|перешлю|отправлю|зафиксир|запиш|перезвон)/i.test(
    mgrLower
  );

  const checklist: CallChecklistItem[] = [
    {
      key: "greeting",
      label: CALL_CHECKLIST_ITEMS[0].label,
      status: hasGreeting ? "ok" : "missing",
      score: hasGreeting ? 15 : 0,
      comment: hasGreeting
        ? "Менеджер поприветствовал клиента."
        : "Не зафиксировано приветствие и представление.",
    },
    {
      key: "needs",
      label: CALL_CHECKLIST_ITEMS[1].label,
      status: hasNeeds ? "ok" : "missing",
      score: hasNeeds ? 20 : 0,
      comment: hasNeeds
        ? "В речи менеджера есть уточняющие вопросы."
        : "Менеджер не задал вопросы для выявления потребности.",
    },
    {
      key: "value_before_price",
      label: CALL_CHECKLIST_ITEMS[2].label,
      status: mentionedPrice ? (hasValue ? "ok" : "risk") : "ok",
      score: mentionedPrice ? (hasValue ? 15 : 5) : 10,
      comment: mentionedPrice
        ? hasValue
          ? "Ценность и условия озвучены вместе с ценой."
          : "Названа цена без объяснения ценности и состава услуги."
        : "Прямой вилки цены в расшифровке нет — убедитесь, что клиент понял бюджет.",
    },
    {
      key: "objections",
      label: CALL_CHECKLIST_ITEMS[3].label,
      status: !clientObjected ? "ok" : handledObjection ? "ok" : "missing",
      score: !clientObjected ? 15 : handledObjection ? 15 : 0,
      comment: !clientObjected
        ? "Явных возражений в разговоре не прозвучало."
        : handledObjection
          ? "Менеджер попытался отработать возражение клиента."
          : "Возражение («дорого» / «подумаю») оставлено без отработки.",
    },
    {
      key: "next_step",
      label: CALL_CHECKLIST_ITEMS[4].label,
      status: hasNextStep ? "ok" : "missing",
      score: hasNextStep ? 15 : 0,
      comment: hasNextStep
        ? "Есть конкретный следующий шаг."
        : "Не зафиксирован конкретный следующий шаг и срок контакта.",
    },
    {
      key: "tone",
      label: CALL_CHECKLIST_ITEMS[5].label,
      status: hasRude ? "risk" : "ok",
      score: hasRude ? 5 : 10,
      comment: hasRude
        ? "Встречаются пассивные или неуверенные формулировки («если надумаете — звоните»)."
        : "Тон деловой и корректный.",
    },
    {
      key: "crm_capture",
      label: CALL_CHECKLIST_ITEMS[6].label,
      status: hasCrmCapture ? "ok" : "risk",
      score: hasCrmCapture ? 10 : 0,
      comment: hasCrmCapture
        ? "Договорились о канале связи или повторном контакте."
        : "Не зафиксирован способ отправки КП/напоминания в мессенджер или CRM.",
    },
  ];

  const totalScore = Math.max(
    0,
    Math.min(100, checklist.reduce((acc, item) => acc + item.score, 0))
  );

  const mistakes: CallMistakeItem[] = [];
  const missedObjections: string[] = [];
  const recommendations: string[] = [];

  if (clientObjected && !handledObjection) {
    missedObjections.push("Возражение «дорого» / «подумаю»");
    const objLine =
      dialogue.find((t) => t.speaker === "client" && /(дорого|подумаю|дешевле)/i.test(t.text))
        ?.text || "Клиент выразил сомнение по цене";
    mistakes.push({
      quote: objLine.slice(0, 220),
      why: "Клиент ушёл в сомнение, а менеджер не уточнил критерий выбора и не защитил ценность.",
      betterReply:
        "«Понимаю вас, давайте уточню: сравниваете по итоговому результату или по ежемесячному платежу? Могу показать, что входит в стоимость и предложить вариант под ваш бюджет.»",
    });
    recommendations.push("Отрабатывать «дорого» и «подумаю» через уточняющий вопрос и кейс.");
  }

  if (mentionedPrice && !hasValue) {
    mistakes.push({
      quote:
        dialogue
          .find((t) => t.speaker === "manager" && /(тыс|₸|тенге|цена|стоит)/i.test(t.text))
          ?.text.slice(0, 220) || "Озвучивание цены без контекста",
      why: "Цена названа до выявления задачи и без показа результата, поэтому клиент сравнивает только по цифре.",
      betterReply:
        "«Чтобы назвать точную стоимость, уточню 2 вопроса по вашей задаче — тогда предложу 2 подходящих варианта с понятным составом работ.»",
    });
    recommendations.push("Сначала выявлять задачу и ценность, затем называть вилку цены.");
  }

  if (!hasNextStep) {
    mistakes.push({
      quote:
        dialogue
          .filter((t) => t.speaker === "manager")
          .slice(-1)[0]
          ?.text.slice(0, 220) || "Завершение звонка без шага",
      why: "Разговор завершился без конкретной даты/времени следующего касания — высокий риск потери лида.",
      betterReply:
        "«Давайте я отправлю расчёт и примеры в WhatsApp, и мы созвонимся завтра в 15:00 на 5 минут, чтобы зафиксировать решение. Удобно?»",
    });
    recommendations.push("Заканчивать каждый звонок конкретным шагом и временем созвона.");
  }

  if (!hasNeeds) {
    recommendations.push("Задавать минимум 2–3 открытых вопроса о задаче и сроках клиента.");
  }

  const isLostOpportunity =
    (!hasNextStep && clientObjected) ||
    (!hasNextStep && totalScore < 55) ||
    (clientObjected && !handledObjection && totalScore < 65);

  const summary = `Пресет «${getPresetLabel(preset)}». Оценка звонка: ${totalScore}/100. ${
    isLostOpportunity
      ? "Высокий риск потери сделки: не закрыт следующий шаг или возражение."
      : "Ключевые договорённости частично соблюдены, есть точки роста по чек-листу."
  }`;

  return {
    dialogue,
    score: totalScore,
    isLostOpportunity,
    checklist,
    mistakes: mistakes.slice(0, 5),
    missedObjections: missedObjections.slice(0, 8),
    summary,
    recommendations: recommendations.length
      ? recommendations.slice(0, 6)
      : ["Поддерживать текущий скрипт и фиксировать договорённости в CRM."],
  };
}

function clampStr(val: unknown, maxLen: number): string {
  return typeof val === "string" ? val.trim().slice(0, maxLen) : "";
}

/** Жёсткая валидация JSON-ответа LLM с откатом на fallback при любом нарушении схемы. */
export function parseLlmCallAuditJson(
  rawText: string,
  fallback: CallEvaluationResult
): CallEvaluationResult {
  try {
    const cleaned = rawText
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const obj = JSON.parse(cleaned) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return fallback;
    }

    const scoreRaw = Number(obj.score);
    const score = Number.isFinite(scoreRaw)
      ? Math.max(0, Math.min(100, Math.round(scoreRaw)))
      : fallback.score;

    const isLostOpportunity =
      typeof obj.isLostOpportunity === "boolean"
        ? obj.isLostOpportunity
        : fallback.isLostOpportunity;

    const dialogue: CallDialogueTurn[] = Array.isArray(obj.dialogue)
      ? obj.dialogue
          .map((row) => {
            if (!row || typeof row !== "object") return null;
            const r = row as Record<string, unknown>;
            const speaker = r.speaker === "client" ? "client" : r.speaker === "manager" ? "manager" : null;
            const text = clampStr(r.text, 1000);
            if (!speaker || !text) return null;
            return { speaker, text };
          })
          .filter((x): x is CallDialogueTurn => x !== null)
          .slice(0, 80)
      : fallback.dialogue;

    const rawChecklist = Array.isArray(obj.checklist) ? obj.checklist : [];
    const checklistMap = new Map<string, CallChecklistItem>();
    for (const row of rawChecklist) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      const key = clampStr(r.key, 60);
      const canonical = CALL_CHECKLIST_ITEMS.find((c) => c.key === key);
      if (!canonical) continue;
      const status =
        r.status === "ok" || r.status === "risk" || r.status === "missing"
          ? r.status
          : "risk";
      const sRaw = Number(r.score);
      const itemScore = Number.isFinite(sRaw)
        ? Math.max(0, Math.min(20, Math.round(sRaw)))
        : 0;
      const comment = clampStr(r.comment, 300) || "Без комментария";
      checklistMap.set(canonical.key, {
        key: canonical.key,
        label: canonical.label,
        status,
        score: itemScore,
        comment,
      });
    }

    const checklist: CallChecklistItem[] = CALL_CHECKLIST_ITEMS.map((c) => {
      return (
        checklistMap.get(c.key) ||
        fallback.checklist.find((f) => f.key === c.key) || {
          key: c.key,
          label: c.label,
          status: "risk",
          score: 0,
          comment: "Нет данных",
        }
      );
    });

    const mistakes: CallMistakeItem[] = Array.isArray(obj.mistakes)
      ? obj.mistakes
          .map((row) => {
            if (!row || typeof row !== "object") return null;
            const r = row as Record<string, unknown>;
            const quote = clampStr(r.quote, 260);
            const why = clampStr(r.why, 320);
            const betterReply = clampStr(r.betterReply, 400);
            if (!quote || !why || !betterReply) return null;
            return { quote, why, betterReply };
          })
          .filter((x): x is CallMistakeItem => x !== null)
          .slice(0, 5)
      : fallback.mistakes;

    const toStrArr = (val: unknown, fb: string[], maxItems: number): string[] =>
      Array.isArray(val)
        ? val
            .filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
            .map((x) => x.trim().slice(0, 240))
            .slice(0, maxItems)
        : fb;

    return {
      dialogue: dialogue.length > 0 ? dialogue : fallback.dialogue,
      score,
      isLostOpportunity,
      checklist,
      mistakes,
      missedObjections: toStrArr(obj.missedObjections, fallback.missedObjections, 8),
      summary: clampStr(obj.summary, 600) || fallback.summary,
      recommendations: toStrArr(obj.recommendations, fallback.recommendations, 8),
    };
  } catch {
    return fallback;
  }
}

function resolveCallAuditLlmConfig(): {
  url: string;
  apiKey: string;
  model: string;
} | null {
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) {
    return {
      apiKey: openRouterKey,
      url: "https://openrouter.ai/api/v1/chat/completions",
      model:
        process.env.SALES_CALL_AUDIT_LLM_MODEL?.trim() ||
        process.env.SALES_AUDIT_LLM_MODEL?.trim() ||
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
      model:
        process.env.SALES_CALL_AUDIT_LLM_MODEL?.trim() ||
        process.env.SALES_AUDIT_LLM_MODEL?.trim() ||
        "gpt-4o-mini",
    };
  }

  return null;
}

/** LLM-разбор замаскированной расшифровки звонка (или fallback при отсутствии ключа/сбое сети). */
export async function defaultEvaluateCallTranscript(params: {
  maskedTranscript: string;
  preset: CallChecklistPresetId;
}): Promise<CallEvaluationResult> {
  const fallback = fallbackEvaluateCall(params.maskedTranscript, params.preset);
  const cfg = resolveCallAuditLlmConfig();
  if (!cfg) {
    return fallback;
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
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "Ты строгий РОП и эксперт по контролю качества звонков (рынок РК/СНГ, суммы в ₸). " +
              "Не выдумывай факты — опирайся только на переданный текст. Отвечай СТРОГО валидным JSON без markdown:\n" +
              "{\n" +
              '  "dialogue": [{"speaker": "manager"|"client", "text": "..."}],\n' +
              '  "score": 0..100,\n' +
              '  "isLostOpportunity": boolean,\n' +
              '  "checklist": [{"key": "greeting"|"needs"|"value_before_price"|"objections"|"next_step"|"tone"|"crm_capture", "status": "ok"|"risk"|"missing", "score": 0..20, "comment": "..."}],\n' +
              '  "mistakes": [{"quote": "...", "why": "...", "betterReply": "..."}],\n' +
              '  "missedObjections": ["..."],\n' +
              '  "summary": "краткое резюме до 400 символов на русском",\n' +
              '  "recommendations": ["конкретная рекомендация"]\n' +
              "}",
          },
          {
            role: "user",
            content: JSON.stringify({
              preset: getPresetLabel(params.preset),
              transcript: params.maskedTranscript.slice(0, 12_000),
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fallback;
    }

    const data = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content || "";
    return content ? parseLlmCallAuditJson(content, fallback) : fallback;
  } catch {
    return fallback;
  }
}

export function buildCallAuditSummary(
  rows: Array<{
    status?: string;
    managerId: string | null;
    managerName: string | null;
    score: number;
    isLostOpportunity: boolean;
    estimatedLossKzt: number | null;
    checklistJson: unknown;
  }>
): CallAuditSummary {
  // В KPI и рейтинге учитываем только завершённые разборы, чтобы звонки в очереди/с ошибкой не занижали балл.
  const completed = rows.filter((r) => !r.status || r.status === "completed");
  const totalCalls = completed.length;
  const avgScore =
    totalCalls > 0
      ? Math.round(completed.reduce((acc, r) => acc + r.score, 0) / totalCalls)
      : 0;
  let lostCount = 0;
  let estimatedLossKzt = 0;
  const issueCounts = new Map<string, number>();
  const mgrMap = new Map<
    string,
    {
      managerId: string | null;
      managerName: string;
      callsCount: number;
      scoreSum: number;
      lostCount: number;
      estimatedLossKzt: number;
    }
  >();

  for (const r of completed) {
    if (r.isLostOpportunity) {
      lostCount += 1;
      if (r.estimatedLossKzt && r.estimatedLossKzt > 0) {
        estimatedLossKzt += r.estimatedLossKzt;
      }
    }

    if (Array.isArray(r.checklistJson)) {
      for (const item of r.checklistJson) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (rec.status === "missing" || rec.status === "risk") {
          const label = clampStr(rec.label, 120);
          if (label) {
            issueCounts.set(label, (issueCounts.get(label) || 0) + 1);
          }
        }
      }
    }

    const mgrName = (r.managerName || "").trim() || "Без менеджера";
    const mgrKey = r.managerId || `name:${mgrName.toLowerCase()}`;
    const prev = mgrMap.get(mgrKey) || {
      managerId: r.managerId,
      managerName: mgrName,
      callsCount: 0,
      scoreSum: 0,
      lostCount: 0,
      estimatedLossKzt: 0,
    };
    prev.callsCount += 1;
    prev.scoreSum += r.score;
    if (r.isLostOpportunity) {
      prev.lostCount += 1;
      if (r.estimatedLossKzt && r.estimatedLossKzt > 0) {
        prev.estimatedLossKzt += r.estimatedLossKzt;
      }
    }
    mgrMap.set(mgrKey, prev);
  }

  const topIssues = Array.from(issueCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([issue, count]) => ({ issue, count }));

  const managers: CallAuditManagerStats[] = Array.from(mgrMap.entries())
    .map(([managerKey, v]) => ({
      managerKey,
      managerId: v.managerId,
      managerName: v.managerName,
      callsCount: v.callsCount,
      avgScore: Math.round(v.scoreSum / v.callsCount),
      lostCount: v.lostCount,
      estimatedLossKzt: v.estimatedLossKzt,
    }))
    .sort((a, b) => b.avgScore - a.avgScore || b.callsCount - a.callsCount);

  return {
    totalCalls,
    avgScore,
    lostCount,
    estimatedLossKzt,
    topIssues,
    managers,
  };
}

function sanitizePositiveInt(raw: unknown, max: number): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(max, Math.round(num));
}

/** Создание нового AI-разбора звонка (только admin тенанта). */
export async function createCallAuditForActor(params: {
  actor: CrmActor;
  audio?: { buffer: Buffer; filename: string } | null;
  transcriptText?: string | null;
  managerId?: string | null;
  managerName?: string | null;
  clientLabel?: string | null;
  dealId?: string | null;
  checklistPreset?: string | null;
  estimatedDealKzt?: unknown;
  durationSec?: unknown;
  transcriber?: CallTranscriberFn;
  evaluator?: CallEvaluatorFn;
}) {
  const { actor } = params;
  if (actor.role !== "admin") {
    return {
      ok: false as const,
      status: 403,
      error: "Загружать и разбирать звонки может только admin тенанта",
    };
  }

  let resolvedManagerId: string | null = params.managerId?.trim() || null;
  let resolvedManagerName: string | null = params.managerName?.trim().slice(0, 120) || null;

  if (resolvedManagerId) {
    const member = await prisma.tenantUser.findFirst({
      where: {
        id: resolvedManagerId,
        workspaceId: actor.workspaceId,
      },
      select: { id: true, name: true },
    });
    if (!member) {
      return {
        ok: false as const,
        status: 400,
        error: "Выбранный менеджер не найден в этом workspace",
      };
    }
    resolvedManagerId = member.id;
    // При выборе реального сотрудника всегда берём каноническое имя из БД,
    // чтобы не допустить рассинхрона рейтинга менеджеров (например, после демо-пресета).
    resolvedManagerName = member.name;
  }

  const preset = normalizeChecklistPreset(params.checklistPreset);
  const estimatedDealKzt = sanitizePositiveInt(params.estimatedDealKzt, 500_000_000);
  const durationSec = sanitizePositiveInt(params.durationSec, 86_400);
  const clientLabel = params.clientLabel?.trim().slice(0, 160) || null;
  const dealId = params.dealId?.trim().slice(0, 100) || null;

  let filename = "transcript.txt";
  let mimeType = "text/plain";
  let sizeBytes = 0;
  let finalTranscript = (params.transcriptText || "").trim();

  if (params.audio) {
    const validated = validateCallAudioFile(params.audio.buffer, params.audio.filename);
    if (!validated.ok) {
      return { ok: false as const, status: validated.status, error: validated.error };
    }
    filename = validated.safeDisplayName;
    mimeType = validated.mimeType;
    sizeBytes = params.audio.buffer.length;

    const transcriber = params.transcriber ?? defaultTranscribeCallAudio;
    const tr = await transcriber({
      buffer: params.audio.buffer,
      canonicalExt: validated.canonicalExt,
    });
    if (!tr.ok) {
      return { ok: false as const, status: tr.status, error: tr.error };
    }
    finalTranscript = tr.text.trim();
  } else {
    sizeBytes = Buffer.byteLength(finalTranscript, "utf8");
  }

  if (finalTranscript.length < MIN_TRANSCRIPT_CHARS) {
    return {
      ok: false as const,
      status: 400,
      error: `Расшифровка слишком короткая (минимум ${MIN_TRANSCRIPT_CHARS} символов)`,
    };
  }
  if (finalTranscript.length > MAX_TRANSCRIPT_CHARS) {
    finalTranscript = finalTranscript.slice(0, MAX_TRANSCRIPT_CHARS);
  }

  const maskedTranscript = maskCallPiiForLlm(finalTranscript);
  const evaluator = params.evaluator ?? defaultEvaluateCallTranscript;
  const evalRes = await evaluator({ maskedTranscript, preset });

  const estimatedLossKzt =
    evalRes.isLostOpportunity && estimatedDealKzt ? estimatedDealKzt : null;

  const created = await prisma.salesCallAudit.create({
    data: {
      workspaceId: actor.workspaceId,
      uploadedById: actor.userId,
      managerId: resolvedManagerId,
      managerName: resolvedManagerName,
      source: "manual",
      dealId,
      clientLabel,
      filename,
      mimeType,
      sizeBytes,
      durationSec,
      checklistPreset: preset,
      status: "completed",
      transcriptText: maskedTranscript,
      dialogueJson: evalRes.dialogue as never,
      score: evalRes.score,
      isLostOpportunity: evalRes.isLostOpportunity,
      estimatedLossKzt,
      checklistJson: evalRes.checklist as never,
      mistakesJson: evalRes.mistakes as never,
      missedObjections: evalRes.missedObjections,
      summary: evalRes.summary,
      recommendations: evalRes.recommendations,
    },
  });

  return { ok: true as const, call: stripSensitiveCallFields(created) };
}

/** Удаляет внутренние поля (в частности recordingUrl с возможными токенами АТС/CRM) перед выдачей клиенту. */
function stripSensitiveCallFields<T extends Record<string, unknown>>(
  row: T
): Omit<T, "recordingUrl"> {
  const copy = { ...row };
  delete copy.recordingUrl;
  return copy;
}

export async function listCallAuditsForActor(
  actor: CrmActor,
  opts?: { managerId?: string | null }
) {
  const requestedMgr = opts?.managerId?.trim() || null;

  if (actor.role === "manager") {
    if (requestedMgr && requestedMgr !== actor.userId) {
      return {
        ok: false as const,
        status: 403,
        error: "Менеджер может просматривать только свои звонки",
      };
    }
    const calls = await prisma.salesCallAudit.findMany({
      where: {
        workspaceId: actor.workspaceId,
        managerId: actor.userId,
      },
      orderBy: { createdAt: "desc" },
      take: MAX_LIST_CALLS,
    });
    return {
      ok: true as const,
      calls: calls.map(stripSensitiveCallFields),
      summary: buildCallAuditSummary(calls),
    };
  }

  const calls = await prisma.salesCallAudit.findMany({
    where: {
      workspaceId: actor.workspaceId,
      ...(requestedMgr ? { managerId: requestedMgr } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: MAX_LIST_CALLS,
  });

  return {
    ok: true as const,
    calls: calls.map(stripSensitiveCallFields),
    summary: buildCallAuditSummary(calls),
  };
}

export async function getCallAuditDetailForActor(actor: CrmActor, id: string) {
  const call = await prisma.salesCallAudit.findUnique({ where: { id } });
  if (!call || call.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Разбор звонка не найден" };
  }
  if (actor.role === "manager" && call.managerId !== actor.userId) {
    return { ok: false as const, status: 403, error: "Нет доступа к чужому звонку" };
  }
  return { ok: true as const, call: stripSensitiveCallFields(call) };
}

export async function deleteCallAuditForActor(actor: CrmActor, id: string) {
  if (actor.role !== "admin") {
    return {
      ok: false as const,
      status: 403,
      error: "Удалять разборы звонков может только admin тенанта",
    };
  }
  const existing = await prisma.salesCallAudit.findUnique({
    where: { id },
    select: { id: true, workspaceId: true },
  });
  if (!existing || existing.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Разбор звонка не найден" };
  }
  await prisma.salesCallAudit.delete({ where: { id: existing.id } });
  return { ok: true as const };
}

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[\s\t\r]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function exportCallAuditsCsvForActor(
  actor: CrmActor,
  opts?: { managerId?: string | null }
): Promise<{ ok: true; csv: string } | { ok: false; status: number; error: string }> {
  const list = await listCallAuditsForActor(actor, opts);
  if (!list.ok) return list;

  const header = [
    "call_id",
    "created_at",
    "manager_name",
    "client_label",
    "checklist_preset",
    "score",
    "is_lost_opportunity",
    "estimated_loss_kzt",
    "missed_objections",
    "summary",
    "recommendations",
  ].join(",");

  const completedCalls = list.calls.filter(
    (c) => !c.status || c.status === "completed"
  );

  const rows = completedCalls.map((c) =>
    [
      c.id,
      c.createdAt.toISOString(),
      c.managerName || "",
      c.clientLabel || "",
      c.checklistPreset,
      c.score,
      c.isLostOpportunity ? "true" : "false",
      c.estimatedLossKzt ?? "",
      c.missedObjections.join("; "),
      c.summary,
      c.recommendations.join("; "),
    ]
      .map(sanitizeCsvCell)
      .join(",")
  );

  return { ok: true, csv: `\uFEFF${[header, ...rows].join("\r\n")}` };
}
