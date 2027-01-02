import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { ingestCrmLeadEvent } from "@/lib/crm-service";
import { SERVICE_CATALOG } from "@/lib/service-catalog";
import { DEFAULT_WORKSPACE_ID } from "@/lib/workspace-modules";

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 5;

const ipBuckets = new Map<string, number[]>();

/** Сбрасывает in-memory лимит запросов (для unit-тестов). */
export function resetCatalogLeadRateLimit(): void {
  ipBuckets.clear();
}

function getClientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function checkRateLimit(ip: string, nowMs: number): boolean {
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  if (ipBuckets.size > 1000) {
    for (const [k, stamps] of ipBuckets.entries()) {
      const alive = stamps.filter((ts) => ts > cutoff);
      if (alive.length === 0) ipBuckets.delete(k);
      else ipBuckets.set(k, alive);
    }
  }
  const recent = (ipBuckets.get(ip) || []).filter((ts) => ts > cutoff);
  if (recent.length >= RATE_LIMIT_MAX) {
    ipBuckets.set(ip, recent);
    return false;
  }
  recent.push(nowMs);
  ipBuckets.set(ip, recent);
  return true;
}

function clip(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

function resolveTelegramChatId(): string | null {
  const explicit = (process.env.TELEGRAM_ADMIN_CHAT_ID || "").trim();
  if (explicit) return explicit;
  const list = (process.env.CRM_ADMIN_TELEGRAM_IDS || "").trim();
  if (!list) return null;
  const firstNumeric = list
    .split(",")
    .map((s) => s.trim())
    .find((s) => /^-?\d+$/.test(s));
  return firstNumeric || null;
}

async function notifyTelegramCatalogLead(text: string): Promise<void> {
  const token = (process.env.ADMIN_BOT_TOKEN || "").trim();
  const chatId = resolveTelegramChatId();
  if (!token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: text.slice(0, 3800),
      }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    console.warn(
      "[catalog-lead] не удалось отправить уведомление в Telegram:",
      err instanceof Error ? err.message : String(err)
    );
  }
}

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }

  const record = body as Record<string, unknown>;

  // Honeypot: ботам отдаём успешный ответ без записи в CRM и уведомлений
  const honeypot = clip(record.website, 200);
  if (honeypot) {
    return jsonResponse({ ok: true, accepted: true });
  }

  const ip = getClientIp(request);
  if (!checkRateLimit(ip, Date.now())) {
    return jsonResponse(
      { error: "Слишком много заявок за короткое время. Попробуйте через 10 минут." },
      429
    );
  }

  const name = clip(record.name, 120);
  const contact = clip(record.contact, 120);
  const company = clip(record.company, 120);
  const comment = clip(record.comment, 1500);
  const packageName = clip(record.packageName, 120);
  const sourcePage = record.sourcePage === "training" ? "training" : "catalog";

  if (name.length < 2) {
    return jsonResponse(
      { error: "Укажите ваше имя (минимум 2 символа)." },
      400
    );
  }
  if (contact.length < 4) {
    return jsonResponse(
      { error: "Укажите телефон, WhatsApp или @telegram для связи." },
      400
    );
  }

  const catalogMap = new Map(SERVICE_CATALOG.map((item) => [item.id, item]));
  const rawIds = Array.isArray(record.selectedIds) ? record.selectedIds : [];
  const uniqueIds = Array.from(
    new Set(rawIds.filter((id): id is string => typeof id === "string").map((id) => id.trim()))
  ).slice(0, 20);
  const selectedModules = uniqueIds
    .map((id) => catalogMap.get(id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const tmeMatch = contact.match(/^(?:https?:\/\/)?t\.me\/([A-Za-z0-9_]{3,64})\/?$/i);
  const isTelegramHandle = contact.startsWith("@") || Boolean(tmeMatch);
  const isEmail = emailRe.test(contact);

  const email = isEmail ? contact : undefined;
  const username = isTelegramHandle
    ? (tmeMatch ? tmeMatch[1] : contact.slice(1).trim()) || undefined
    : undefined;
  const phone = !isEmail && !isTelegramHandle ? contact : undefined;

  const subjectSuffix = packageName
    ? packageName
    : selectedModules.length > 0
      ? selectedModules[0].title.split(" (")[0]
      : sourcePage === "training"
        ? "Офлайн-обучение Claude Code"
        : "Консультация";

  const titlePrefix = sourcePage === "training" ? "Заявка на обучение" : "Заявка с каталога";
  const title = `${titlePrefix}: ${name} — ${subjectSuffix}`.slice(0, 180);

  const noteLines = [
    sourcePage === "training"
      ? "Источник: лендинг обучения maydi (/training)"
      : "Источник: публичный каталог maydi (/catalog)",
    `Контакт: ${contact}`,
  ];
  if (company) noteLines.push(`Компания / ниша: ${company}`);
  if (packageName) noteLines.push(`Формат подключения: ${packageName}`);
  if (selectedModules.length > 0) {
    noteLines.push(
      `Выбранные решения (${selectedModules.length}): ${selectedModules
        .map((m) => m.title.split(" (")[0])
        .join(", ")}`
    );
  }
  if (comment) noteLines.push(`Комментарий:\n${comment}`);

  const eventId = `${sourcePage}:${crypto.randomUUID()}`;

  try {
    const res = await ingestCrmLeadEvent({
      workspaceId: DEFAULT_WORKSPACE_ID,
      eventId,
      source: "web",
      name,
      phone,
      email,
      username,
      title,
      notes: noteLines.join("\n"),
    });

    await notifyTelegramCatalogLead(
      [
        sourcePage === "training"
          ? "Новая заявка на корпоративное обучение maydi"
          : "Новая заявка с каталога maydi",
        `Имя: ${name}`,
        `Контакт: ${contact}`,
        company ? `Компания: ${company}` : "",
        packageName ? `Пакет: ${packageName}` : "",
        selectedModules.length > 0
          ? `Решения: ${selectedModules.map((m) => m.title.split(" (")[0]).join(", ")}`
          : "",
        comment ? `Комментарий: ${comment}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    );

    return jsonResponse(
      { ok: true, dealId: res.dealId, leadId: res.leadId },
      201
    );
  } catch (err) {
    console.error("[catalog-lead] ошибка сохранения заявки:", err);
    return jsonResponse(
      { error: "Не удалось сохранить заявку. Попробуйте ещё раз чуть позже." },
      500
    );
  }
}
