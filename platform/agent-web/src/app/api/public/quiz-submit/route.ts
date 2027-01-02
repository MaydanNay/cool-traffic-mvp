import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { sendEventToCoolTraffic } from "@/lib/cool-traffic-client";
import { ingestCrmLeadEvent } from "@/lib/crm-service";
import { prisma } from "@/lib/prisma";
import {
  type QuizAnswerInput,
  buildFbcFromFbclid,
  evaluateQuizSubmission,
} from "@/lib/quiz-funnel";
import { getQuizBySlug } from "@/lib/quiz-store";
import { DEFAULT_WORKSPACE_ID, normalizeWorkspaceId } from "@/lib/workspace-modules";

export const dynamic = "force-dynamic";

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX = 8;
const MAX_BODY_BYTES = 16_000;

const ipBuckets = new Map<string, number[]>();

/** Сбрасывает in-memory лимит запросов (для модульных тестов). */
export function resetQuizSubmitRateLimit(): void {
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

async function notifyTelegramQuizLead(text: string): Promise<void> {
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
      "[quiz-submit] не удалось отправить уведомление в Telegram:",
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function POST(request: Request) {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ error: "Не удалось прочитать запрос." }, { status: 400 });
  }
  if (rawText.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "Слишком большой размер запроса." }, { status: 413 });
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return NextResponse.json({ error: "Некорректный JSON." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON." }, { status: 400 });
  }

  const record = body as Record<string, unknown>;

  // Honeypot: ботам отдаём тихий успешный ответ без записи в БД и без событий в CAPI.
  if (clip(record.website, 200)) {
    return NextResponse.json({ ok: true, accepted: true });
  }

  const ip = getClientIp(request);
  if (!checkRateLimit(ip, Date.now())) {
    return NextResponse.json(
      { error: "Слишком много заявок за короткое время. Попробуйте через 10 минут." },
      { status: 429 }
    );
  }

  let workspaceId = DEFAULT_WORKSPACE_ID;
  if (typeof record.workspaceId === "string" && record.workspaceId.trim()) {
    try {
      workspaceId = normalizeWorkspaceId(record.workspaceId);
    } catch {
      return NextResponse.json({ error: "Некорректный идентификатор workspace." }, { status: 400 });
    }
  }

  const slug = clip(record.slug, 64).toLowerCase();
  const name = clip(record.name, 120);
  const contact = clip(record.contact, 120);

  if (name.length < 2) {
    return NextResponse.json(
      { error: "Укажите ваше имя (минимум 2 символа)." },
      { status: 400 }
    );
  }
  if (contact.length < 5) {
    return NextResponse.json(
      { error: "Укажите телефон, WhatsApp или @telegram для связи." },
      { status: 400 }
    );
  }

  const quiz = await getQuizBySlug(slug, workspaceId);
  if (!quiz) {
    return NextResponse.json({ error: "Квиз не найден." }, { status: 404 });
  }

  const rawAnswers = Array.isArray(record.answers) ? record.answers : [];
  const answers: QuizAnswerInput[] = rawAnswers
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .slice(0, 12)
    .map((item) => ({
      questionId: clip(item.questionId, 64),
      optionId: clip(item.optionId, 64),
    }));

  // Строго серверная квалификация — клиент не может подделать балл или статус.
  const evaluation = evaluateQuizSubmission(quiz, answers);

  const attrRaw =
    record.attribution && typeof record.attribution === "object" && !Array.isArray(record.attribution)
      ? (record.attribution as Record<string, unknown>)
      : {};

  const fbclid = clip(attrRaw.fbclid, 200) || undefined;
  const fbc = clip(attrRaw.fbc, 260) || buildFbcFromFbclid(fbclid);
  const fbp = clip(attrRaw.fbp, 200) || undefined;
  const adId = clip(attrRaw.adId, 80) || undefined;
  const campaignId = clip(attrRaw.campaignId, 80) || undefined;
  const utmSource = clip(attrRaw.utmSource, 80) || undefined;
  const utmMedium = clip(attrRaw.utmMedium, 80) || undefined;
  const utmCampaign = clip(attrRaw.utmCampaign, 120) || undefined;
  const utmContent = clip(attrRaw.utmContent, 120) || undefined;
  const utmTerm = clip(attrRaw.utmTerm, 120) || undefined;
  const pageUrl = clip(attrRaw.pageUrl, 300) || undefined;

  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const tmeMatch = contact.match(/^(?:https?:\/\/)?t\.me\/([A-Za-z0-9_]{3,64})\/?$/i);
  const isTelegramHandle = contact.startsWith("@") || Boolean(tmeMatch);
  const isEmail = emailRe.test(contact);

  const email = isEmail ? contact : undefined;
  const username = isTelegramHandle
    ? (tmeMatch ? tmeMatch[1] : contact.slice(1).trim()) || undefined
    : undefined;
  const phone = !isEmail && !isTelegramHandle ? contact : undefined;

  const title = `Квиз «${quiz.title}»: ${name} [${evaluation.scorePct}%]`.slice(0, 180);

  const noteLines = [
    `Источник: квиз-лендинг /quiz/${quiz.slug}`,
    `Статус квалификации: ${evaluation.tierLabel} (${evaluation.score}/${evaluation.maxScore} баллов, ${evaluation.scorePct}%)`,
    `Порог квалификации: ${quiz.qualificationThreshold}%`,
    `Контакт: ${contact}`,
  ];
  if (evaluation.summaryLines.length > 0) {
    noteLines.push("", "Ответы:", ...evaluation.summaryLines.map((l) => `• ${l}`));
  }
  const attrLines: string[] = [];
  if (adId) attrLines.push(`ad_id: ${adId}`);
  if (campaignId) attrLines.push(`campaign_id: ${campaignId}`);
  if (utmSource) attrLines.push(`utm_source: ${utmSource}`);
  if (utmMedium) attrLines.push(`utm_medium: ${utmMedium}`);
  if (utmCampaign) attrLines.push(`utm_campaign: ${utmCampaign}`);
  if (utmContent) attrLines.push(`utm_content: ${utmContent}`);
  if (utmTerm) attrLines.push(`utm_term: ${utmTerm}`);
  if (fbclid) attrLines.push(`fbclid: ${fbclid}`);
  if (pageUrl) attrLines.push(`url: ${pageUrl}`);
  if (attrLines.length > 0) {
    noteLines.push("", "Рекламная атрибуция:", ...attrLines);
  }

  const eventId = `quiz:${quiz.slug}:${crypto.randomUUID()}`;

  try {
    const res = await ingestCrmLeadEvent({
      workspaceId,
      eventId,
      source: "web",
      name,
      phone,
      email,
      username,
      adId,
      campaignId,
      title,
      notes: noteLines.join("\n"),
    });

    // Горячих лидов сразу переводим в колонку «Квалифицирован».
    if (evaluation.qualified && res.dealId) {
      try {
        await prisma.deal.updateMany({
          where: { id: res.dealId, workspaceId, stage: "new" },
          data: {
            stage: "qualified",
            amount: quiz.estimatedDealValueKzt > 0 ? quiz.estimatedDealValueKzt : undefined,
            currency: "KZT",
          },
        });
      } catch (err) {
        console.warn(
          "[quiz-submit] не удалось обновить стадию сделки:",
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    // Отправка в Meta CAPI через cool-traffic-mvp (с учётом режима квиза).
    let capiSent = false;
    if (evaluation.shouldSendCapi) {
      const capiRes = await sendEventToCoolTraffic(
        {
          event_id: eventId,
          source: "web",
          event_type: evaluation.capiEventType,
          platform_user_id: phone || contact,
          phone,
          stage: evaluation.qualified ? "qualified" : "new",
          value: evaluation.qualified && quiz.estimatedDealValueKzt > 0
            ? quiz.estimatedDealValueKzt
            : undefined,
          currency: "KZT",
          ad_id: adId,
          campaign_id: campaignId,
          timestamp: new Date().toISOString(),
          raw_referral: {
            quiz_slug: quiz.slug,
            quiz_score: evaluation.scorePct,
            quiz_tier: evaluation.tier,
            fbclid,
            fbc,
            fbp,
            utm_source: utmSource,
            utm_medium: utmMedium,
            utm_campaign: utmCampaign,
            utm_content: utmContent,
            utm_term: utmTerm,
          },
        },
        { workspaceId, maxAttempts: 2, backoffBaseMs: 250 }
      );
      capiSent = Boolean(capiRes.ok && !capiRes.skipped);
    }

    const headerEmoji = evaluation.qualified ? "🔥 Квалифицированный лид" : "Новая заявка";
    await notifyTelegramQuizLead(
      [
        `${headerEmoji} с квиза «${quiz.title}»`,
        `Имя: ${name}`,
        `Контакт: ${contact}`,
        `Оценка: ${evaluation.scorePct}% (${evaluation.tierLabel})`,
        evaluation.summaryLines.length > 0
          ? `Ответы:\n${evaluation.summaryLines.map((l) => `- ${l}`).join("\n")}`
          : "",
        adId || utmCampaign
          ? `Реклама: ${[adId ? `ad_id=${adId}` : "", utmCampaign ? `utm=${utmCampaign}` : ""].filter(Boolean).join(", ")}`
          : "",
        `Meta CAPI: ${capiSent ? `отправлено (${evaluation.capiEventType})` : evaluation.shouldSendCapi ? "пропущено / не подключено" : "не отправлялось (ниже порога)"}`,
      ]
        .filter(Boolean)
        .join("\n")
    );

    return NextResponse.json(
      {
        ok: true,
        dealId: res.dealId,
        leadId: res.leadId,
        evaluation: {
          scorePct: evaluation.scorePct,
          qualified: evaluation.qualified,
          tier: evaluation.tier,
          tierLabel: evaluation.tierLabel,
        },
        capiSent,
      },
      { status: 201 }
    );
  } catch (err) {
    console.error("[quiz-submit] ошибка сохранения заявки:", err);
    return NextResponse.json(
      { error: "Не удалось сохранить заявку. Попробуйте ещё раз чуть позже." },
      { status: 500 }
    );
  }
}
