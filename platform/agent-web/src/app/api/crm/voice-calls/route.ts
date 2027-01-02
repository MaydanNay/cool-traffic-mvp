import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  appendDealLaunchTag,
  buildVoiceWebhookUrl,
  fetchVoiceSalesTemplates,
  getVoiceSalesConfig,
  normalizePhoneToE164,
  triggerVoiceSalesCall,
  type VoiceSalesCallMode,
  type VoiceSalesContextInput,
} from "@/lib/integrations/voice-sales";
import { prisma } from "@/lib/prisma";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

function cleanOpt(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * Статус подключения AI-обзвона (mimora_voice) и список шаблонов сценариев без утечки секретов.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "ai_voice_sales",
    { fallback: Boolean((process.env.VOICE_SALES_URL || "").trim()) }
  );
  const config = await getVoiceSalesConfig(auth.actor.workspaceId);
  const templates =
    enabled && config.configured ? await fetchVoiceSalesTemplates(config) : [];

  return NextResponse.json({
    enabled,
    configured: config.configured,
    webhookConfigured: Boolean(config.webhookSecret),
    webhookUrl: buildVoiceWebhookUrl(auth.actor.workspaceId),
    defaultCompany: config.defaultCompany || null,
    defaultProduct: config.defaultProduct || null,
    defaultBenefit: config.defaultBenefit || null,
    defaultTemplateId: config.defaultTemplateId || null,
    templates,
  });
}

/**
 * Запуск исходящего AI-обзвона (или постановка в очередь) из карточки сделки CRM.
 */
export async function POST(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ error: csrf.error }, { status: csrf.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  const record = body as Record<string, unknown>;

  const auth = await authorizeCrmFromRequest(
    request,
    cleanOpt(record.workspaceId, 80) ?? null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Недостаточно прав для запуска AI-обзвона" },
      { status: 403 }
    );
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "ai_voice_sales",
    { fallback: Boolean((process.env.VOICE_SALES_URL || "").trim()) }
  );
  if (!enabled) {
    return NextResponse.json(
      { error: "Модуль AI-обзвона (ai_voice_sales) отключён для этого workspace" },
      { status: 403 }
    );
  }

  const dealId = cleanOpt(record.dealId, 128);
  if (!dealId) {
    return NextResponse.json({ error: "Укажите dealId" }, { status: 400 });
  }

  const deal = await prisma.deal.findFirst({
    where: { id: dealId, workspaceId: auth.actor.workspaceId },
    include: { lead: true },
  });
  if (!deal) {
    return NextResponse.json({ error: "Сделка не найдена" }, { status: 404 });
  }
  if (auth.actor.role === "manager" && deal.assignedToId !== auth.actor.userId) {
    return NextResponse.json({ error: "Менеджер может запускать AI-обзвон только по своим сделкам" }, { status: 403 });
  }

  const rawPhone = cleanOpt(record.phone, 40) || deal.lead?.phone || "";
  const phoneNumber = normalizePhoneToE164(rawPhone);
  if (!phoneNumber) {
    return NextResponse.json(
      { error: "У сделки нет корректного номера телефона для звонка (E.164)" },
      { status: 400 }
    );
  }

  const config = await getVoiceSalesConfig(auth.actor.workspaceId);
  if (!config.configured) {
    return NextResponse.json(
      { error: "Сервис AI-обзвона не настроен (задайте VOICE_SALES_URL и VOICE_SALES_API_KEY)" },
      { status: 503 }
    );
  }

  const mode: VoiceSalesCallMode = record.mode === "queue" ? "queue" : "immediate";
  // Пустая строка означает «Без шаблона», отсутствие поля — шаблон по умолчанию. Шаблоны есть только у очереди.
  const templateId =
    mode === "queue"
      ? typeof record.templateId === "string"
        ? cleanOpt(record.templateId, 64)
        : config.defaultTemplateId
      : undefined;
  // Общие значения не должны перекрывать то, что задано в шаблоне
  const defaults = templateId ? null : config;
  const leadName =
    cleanOpt(record.leadName, 120) ||
    deal.lead?.name ||
    deal.title ||
    "Клиент";

  const company = cleanOpt(record.company, 120) || defaults?.defaultCompany;
  const reason = cleanOpt(record.reason, 400) || `Заявка: ${deal.title}`;
  const product = cleanOpt(record.product, 300) || defaults?.defaultProduct;
  const benefit = cleanOpt(record.benefit, 400) || defaults?.defaultBenefit;
  const notes = cleanOpt(record.notes, 800);

  let context: VoiceSalesContextInput | undefined;
  if (typeof record.context === "string" && record.context.trim()) {
    context = record.context.trim().slice(0, 10_000);
  } else if (company || product || benefit || reason || notes) {
    const obj: Record<string, string> = {};
    if (company) obj.company = company;
    if (reason) obj.reason = reason;
    if (product) obj.product = product;
    if (benefit) obj.benefit = benefit;
    if (notes) obj.notes = notes;
    context = obj;
  }

  if (mode === "immediate" && !context) {
    return NextResponse.json(
      { error: "Для немедленного звонка укажите контекст (компания, повод, продукт или текст)" },
      { status: 400 }
    );
  }
  if (mode === "queue" && !context && !templateId) {
    return NextResponse.json(
      { error: "Для очереди укажите шаблон (templateId) или контекст звонка" },
      { status: 400 }
    );
  }

  const idempotencyKey =
    cleanOpt(record.idempotencyKey, 128) ||
    `crm:${auth.actor.workspaceId}:${deal.id}:${crypto.randomUUID().slice(0, 8)}`;

  const res = await triggerVoiceSalesCall({
    config,
    mode,
    dealId: deal.id,
    phoneNumber,
    leadName,
    context,
    templateId,
    scriptPrompt: cleanOpt(record.scriptPrompt, 6000),
    voice: cleanOpt(record.voice, 64) || defaults?.defaultVoice,
    idempotencyKey,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  const launchTag =
    res.mode === "queue"
      ? `[AI-обзвон поставлен в очередь${res.queueId ? ` #${res.queueId}` : ""}]`
      : `[AI-обзвон запущен${res.callId ? ` #${res.callId}` : ""}]`;
  await appendDealLaunchTag(deal.id, launchTag).catch((error) =>
    console.error("[api/crm/voice-calls POST] метка запуска не записана", error)
  );

  return NextResponse.json({
    ok: true,
    mode: res.mode,
    callId: res.callId,
    queueId: res.queueId,
    status: res.status,
  });
}
