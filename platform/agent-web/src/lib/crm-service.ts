import type { AgentChannel, Deal, Lead, PipelineStage, Prisma } from "@prisma/client";
import { getCoolTrafficConfig } from "@/lib/cool-traffic-client";
import type { CrmActor } from "@/lib/crm-auth";
import { SALE_CANCELLED, enqueueCrmOutboxEvent } from "@/lib/crm-integrations";
import { prisma } from "@/lib/prisma";
import { triggerReputationOnCrmDealWon } from "@/lib/reputation-service";
import {
  DEFAULT_WORKSPACE_ID,
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
  normalizeWorkspaceId,
} from "@/lib/workspace-modules";

export const PIPELINE_STAGES: PipelineStage[] = [
  "new",
  "in_progress",
  "qualified",
  "won",
  "lost",
];

export const STAGE_LABELS: Record<PipelineStage, string> = {
  new: "Новый",
  in_progress: "В работе",
  qualified: "Квалифицирован",
  won: "Успешно (Оплата)",
  lost: "Отказ / Потерян",
};

export type DealListFilters = {
  stage?: PipelineStage;
  source?: string;
  assignedToId?: string;
  adId?: string;
  campaignId?: string;
  dateFrom?: string;
  dateTo?: string;
  q?: string;
};

export type IngestCrmLeadInput = {
  workspaceId?: string;
  eventId: string;
  source: "whatsapp" | "instagram" | "web" | "meta_leadgen";
  /** Канал переписки, если он не следует из source (Telegram и Viber через Wazzup) */
  channel?: "whatsapp" | "instagram" | "wazzup";
  /** Заявка, к которой уже относится этот чат. Пока она открыта, сообщение идёт в неё. */
  leadId?: string;
  /** Диалог, если его канал отличается от канала заявки (чаты Wazzup) */
  conversationId?: string;
  platformUserId?: string;
  name?: string;
  phone?: string;
  email?: string;
  username?: string;
  adId?: string;
  campaignId?: string;
  ctwaClid?: string;
  title?: string;
  notes?: string;
};

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // Защита от CSV/Formula injection в Excel (включая ведущие пробелы/табы)
  const safe = /^[\s\t\r]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function normalizePhoneDigits(raw: string | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7) return null;
  if (digits.length === 11 && digits.startsWith("8")) {
    return `7${digits.slice(1)}`;
  }
  return digits;
}

function appendNotes(
  existing: string | null | undefined,
  addition: string | undefined
): string | null {
  const add = addition?.trim();
  if (!add) return existing ?? null;
  const cur = existing?.trim();
  if (!cur) return add;
  if (cur.includes(add)) return cur;
  return `${cur}\n---\n${add}`;
}

function asChannel(source: IngestCrmLeadInput["source"]): AgentChannel | null {
  if (source === "whatsapp" || source === "instagram") return source;
  return null;
}

/**
 * Идемпотентный приём лида/события в CRM из agent-web или внешнего вебхука.
 * Повторный вызов с тем же eventId не создаёт дубли и не затирает существующую атрибуцию.
 */
type AdClick = { adId: string | null; campaignId: string | null; ctwaClid: string | null };

/**
 * Что изменить в метке рекламы после нового обращения. Метка всегда берётся от одного перехода:
 * новый клик заменяет её целиком, повторное сообщение того же клика только дополняет пустые поля.
 * Обращение без рекламы ничего не возвращает и поэтому не может затереть метку, записанную параллельно.
 * `newClick` — вместе с меткой нужно обновить источник.
 */
export function adClickPatch(
  current: AdClick,
  input: { adId?: string; campaignId?: string; ctwaClid?: string }
): { newClick: boolean; data: Partial<AdClick> } {
  const adId = input.adId?.trim() || null;
  const campaignId = input.campaignId?.trim() || null;
  const ctwaClid = input.ctwaClid?.trim() || null;
  if (!adId && !ctwaClid) {
    return { newClick: false, data: campaignId && !current.campaignId ? { campaignId } : {} };
  }
  const sameClick = ctwaClid ? ctwaClid === current.ctwaClid : adId === current.adId;
  if (!sameClick) {
    // Кампания у объявления одна: если объявление то же, она остаётся в силе
    const sameAd = Boolean(adId) && adId === current.adId;
    return { newClick: true, data: { adId, campaignId: campaignId ?? (sameAd ? current.campaignId : null), ctwaClid } };
  }
  return {
    newClick: false,
    data: {
      ...(adId && !current.adId ? { adId } : {}),
      ...(campaignId && !current.campaignId ? { campaignId } : {}),
    },
  };
}

export async function ingestCrmLeadEvent(input: IngestCrmLeadInput): Promise<{
  duplicate: boolean;
  leadId: string;
  dealId: string;
}> {
  const workspaceId = normalizeWorkspaceId(input.workspaceId || DEFAULT_WORKSPACE_ID);
  const eventId = input.eventId.trim();
  if (!eventId) {
    throw new Error("eventId обязателен для идемпотентности CRM");
  }

  // 1. Проверка идемпотентности по eventId
  const existingLeadByEvent = await prisma.lead.findUnique({
    where: { eventId },
    select: { id: true },
  });
  const existingDealByEvent = await prisma.deal.findUnique({
    where: { eventId },
    select: { id: true, leadId: true },
  });
  if (existingDealByEvent) {
    return {
      duplicate: true,
      leadId: existingDealByEvent.leadId,
      dealId: existingDealByEvent.id,
    };
  }
  if (existingLeadByEvent) {
    const deal = await prisma.deal.findFirst({
      where: { leadId: existingLeadByEvent.id, workspaceId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    if (deal) {
      return { duplicate: true, leadId: existingLeadByEvent.id, dealId: deal.id };
    }
  }

  const channel = input.channel ?? asChannel(input.source);
  const platformUserId = input.platformUserId?.trim() || null;
  const phone = normalizePhoneDigits(input.phone) || input.phone?.trim() || null;

  // Источник меняем, только пока ID чата заявки от того же канала: иначе в Meta ушёл бы чужой ID
  const sameChat = (saved: { channel: AgentChannel | null; platformUserId: string | null }) =>
    !saved.channel || (saved.channel === channel && saved.platformUserId === platformUserId);

  // 2. Поиск существующего открытого лида в рамках этого workspaceId
  // Сначала заявка этого чата, затем собственная заявка канала и только потом совпадение по телефону
  const lookups: Prisma.LeadWhereInput[] = [];
  if (input.leadId) lookups.push({ id: input.leadId });
  if (channel && platformUserId) lookups.push({ channel, platformUserId });
  if (phone) {
    lookups.push(
      // У заявки из WhatsApp телефон может быть записан только как номер чата
      channel ? { OR: [{ phone }, { channel: "whatsapp", platformUserId: phone }] } : { phone }
    );
  }

  let lead: Prisma.LeadGetPayload<object> | null = null;
  for (const lookup of lookups) {
    lead = await prisma.lead.findFirst({
      where: {
        workspaceId,
        status: { in: ["NEW", "CONTACTED", "QUALIFIED", "CONVERTED"] },
        ...lookup,
      },
      orderBy: { createdAt: "desc" },
    });
    if (lead) break;
  }

  if (lead) {
    // Контакты заполняем только пустые. Метка рекламы — от последнего перехода по объявлению
    const click = adClickPatch(lead, input);
    lead = await prisma.lead.update({
      where: { id: lead.id },
      data: {
        phone: lead.phone ?? phone,
        email: lead.email ?? (input.email?.trim() || null),
        username: lead.username ?? (input.username?.trim().replace(/^@/, "") || null),
        attrSource: click.newClick && sameChat(lead) ? input.source : (lead.attrSource ?? input.source),
        ...click.data,
        notes: appendNotes(lead.notes, input.notes),
      },
    });
  } else {
    const displayName =
      input.name?.trim() ||
      (input.username ? `@${input.username.replace(/^@/, "")}` : "") ||
      phone ||
      platformUserId ||
      "Новый лид";

    lead = await prisma.lead.create({
      data: {
        workspaceId,
        name: displayName.slice(0, 180),
        phone,
        email: input.email?.trim() || null,
        source: input.source,
        channel,
        platformUserId,
        username: input.username?.trim().replace(/^@/, "") || null,
        notes: input.notes?.trim() || null,
        attrSource: input.source,
        adId: input.adId?.trim() || null,
        campaignId: input.campaignId?.trim() || null,
        ctwaClid: input.ctwaClid?.trim() || null,
        eventId,
      },
    });
  }

  // 3. Поиск связанного диалога (если канал мессенджера)
  let conversationId: string | null = input.conversationId ?? null;
  if (!conversationId && channel && platformUserId) {
    const conv = await prisma.agentConversation.findFirst({
      where: { workspaceId, channel, platformUserId },
      orderBy: { lastMessageAt: "desc" },
      select: { id: true },
    });
    conversationId = conv?.id ?? null;
  }

  // 4. Поиск существующей сделки по лиду или создание новой
  let deal = await prisma.deal.findFirst({
    where: {
      workspaceId,
      leadId: lead.id,
      stage: { in: ["new", "in_progress", "qualified"] },
    },
    orderBy: { createdAt: "desc" },
  });

  if (deal) {
    const click = adClickPatch(deal, input);
    deal = await prisma.deal.update({
      where: { id: deal.id },
      data: {
        conversationId: deal.conversationId ?? conversationId,
        source: click.newClick && sameChat(lead) ? input.source : (deal.source ?? input.source),
        ...click.data,
        notes: appendNotes(deal.notes, input.notes),
      },
    });
    return { duplicate: false, leadId: lead.id, dealId: deal.id };
  }

  const txResult = await (async (): Promise<
    | { duplicate: true; id: string; leadId: string }
    | { duplicate: false; deal: Awaited<ReturnType<typeof prisma.deal.create>> }
  > => {
    try {
      const created = await prisma.$transaction(async (tx) => {
        const d = await tx.deal.create({
          data: {
            workspaceId,
            leadId: lead.id,
            conversationId,
            title: (input.title?.trim() || `Сделка: ${lead.name}`).slice(0, 180),
            stage: "new",
            source: input.source,
            adId: lead.adId ?? (input.adId?.trim() || null),
            campaignId: lead.campaignId ?? (input.campaignId?.trim() || null),
            ctwaClid: lead.ctwaClid ?? (input.ctwaClid?.trim() || null),
            notes: input.notes?.trim() || null,
            eventId,
          },
        });

        await tx.dealStageHistory.create({
          data: {
            workspaceId,
            dealId: d.id,
            fromStage: null,
            toStage: "new",
            changedBy: "system:ingest",
            note: `Источник: ${input.source}`,
          },
        });
        return d;
      });
      return { duplicate: false, deal: created };
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "P2002") {
        const dup = await prisma.deal.findUnique({
          where: { eventId },
          select: { id: true, leadId: true },
        });
        if (dup) {
          return { duplicate: true, id: dup.id, leadId: dup.leadId };
        }
      }
      throw error;
    }
  })();

  if (txResult.duplicate) {
    return { duplicate: true, leadId: txResult.leadId, dealId: txResult.id };
  }
  const createdDeal = txResult.deal;

  await enqueueCrmOutboxEvent({
    workspaceId,
    eventType: "deal.created",
    idempotencyKey: `deal-created:${createdDeal.id}`,
    payload: {
      dealId: createdDeal.id,
      leadId: lead.id,
      source: createdDeal.source,
      adId: createdDeal.adId,
      ctwaClid: createdDeal.ctwaClid,
    },
  });

  return { duplicate: false, leadId: lead.id, dealId: createdDeal.id };
}

function parseFilterDateBoundary(raw: string | undefined, boundary: "start" | "end"): Date | null {
  const value = raw?.trim();
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const suffix = boundary === "start" ? "T00:00:00.000Z" : "T23:59:59.999Z";
    const parsed = new Date(`${value}${suffix}`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function buildDealWhere(actor: CrmActor, filters: DealListFilters): Prisma.DealWhereInput {
  const where: Prisma.DealWhereInput = {
    workspaceId: actor.workspaceId,
  };

  // Менеджер видит только свои назначенные сделки
  if (actor.role === "manager") {
    where.assignedToId = actor.userId;
  } else if (filters.assignedToId) {
    where.assignedToId = filters.assignedToId;
  }

  if (filters.stage && PIPELINE_STAGES.includes(filters.stage)) {
    where.stage = filters.stage;
  }
  if (filters.source?.trim()) {
    where.source = filters.source.trim();
  }
  if (filters.adId?.trim()) {
    where.adId = filters.adId.trim();
  }
  if (filters.campaignId?.trim()) {
    where.campaignId = filters.campaignId.trim();
  }
  if (filters.dateFrom || filters.dateTo) {
    const createdAt: Prisma.DateTimeFilter = {};
    const from = parseFilterDateBoundary(filters.dateFrom, "start");
    const to = parseFilterDateBoundary(filters.dateTo, "end");
    if (from) createdAt.gte = from;
    if (to) createdAt.lte = to;
    if (createdAt.gte || createdAt.lte) where.createdAt = createdAt;
  }
  if (filters.q?.trim()) {
    const q = filters.q.trim();
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { lead: { name: { contains: q, mode: "insensitive" } } },
      { lead: { phone: { contains: q } } },
      { adId: { contains: q } },
    ];
  }

  return where;
}

export async function listDealsForActor(actor: CrmActor, filters: DealListFilters = {}) {
  const where = buildDealWhere(actor, filters);
  return prisma.deal.findMany({
    where,
    include: {
      lead: {
        select: {
          id: true,
          name: true,
          phone: true,
          email: true,
          channel: true,
          platformUserId: true,
          username: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
}

export async function getDealDetailForActor(actor: CrmActor, dealId: string) {
  const deal = await prisma.deal.findUnique({
    where: { id: dealId },
    include: {
      lead: true,
      stageHistory: { orderBy: { createdAt: "desc" } },
      conversation: {
        include: {
          messages: {
            orderBy: { createdAt: "asc" },
            take: 100,
          },
        },
      },
    },
  });

  if (!deal || deal.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Сделка не найдена" };
  }
  if (actor.role === "manager" && deal.assignedToId !== actor.userId) {
    return { ok: false as const, status: 403, error: "Нет доступа к чужой сделке" };
  }

  const tasks = await prisma.crmTask.findMany({
    where: { dealId, workspaceId: actor.workspaceId },
    orderBy: { createdAt: "desc" },
  });

  return { ok: true as const, deal: { ...deal, tasks } };
}

export async function createDealForActor(
  actor: CrmActor,
  input: {
    title: string;
    leadId?: string;
    leadName?: string;
    phone?: string;
    amount?: number;
    currency?: string;
    source?: string;
    adId?: string;
    assignedToId?: string | null;
  }
) {
  if (actor.role === "viewer") {
    return { ok: false as const, status: 403, error: "Роль viewer не может создавать сделки" };
  }

  let leadId = input.leadId?.trim();
  if (leadId) {
    const existingLead = await prisma.lead.findUnique({
      where: { id: leadId },
      select: { id: true, workspaceId: true },
    });
    if (!existingLead || existingLead.workspaceId !== actor.workspaceId) {
      return { ok: false as const, status: 404, error: "Лид не найден в вашем workspace" };
    }
  } else {
    const lead = await prisma.lead.create({
      data: {
        workspaceId: actor.workspaceId,
        name: (input.leadName?.trim() || input.title.trim() || "Клиент").slice(0, 180),
        phone: normalizePhoneDigits(input.phone) || input.phone?.trim() || null,
        source: input.source?.trim() || "web",
        attrSource: input.source?.trim() || "web",
        adId: input.adId?.trim() || null,
        assignedToId: actor.role === "manager" ? actor.userId : input.assignedToId ?? null,
      },
      select: { id: true },
    });
    leadId = lead.id;
  }

  const assignedToId =
    actor.role === "manager" ? actor.userId : input.assignedToId ?? actor.userId;

  if (assignedToId && assignedToId !== actor.userId) {
    const assignee = await prisma.tenantUser.findFirst({
      where: { id: assignedToId, workspaceId: actor.workspaceId, active: true },
      select: { id: true },
    });
    if (!assignee) {
      return { ok: false as const, status: 404, error: "Исполнитель не найден в workspace" };
    }
  }

  const deal = await prisma.$transaction(async (tx) => {
    const created = await tx.deal.create({
      data: {
        workspaceId: actor.workspaceId,
        leadId,
        title: input.title.trim().slice(0, 180),
        stage: "new",
        amount: Number.isFinite(input.amount) ? Number(input.amount) : 0,
        currency: (input.currency || "KZT").toUpperCase(),
        assignedToId,
        source: input.source?.trim() || "web",
        adId: input.adId?.trim() || null,
      },
    });
    await tx.dealStageHistory.create({
      data: {
        workspaceId: actor.workspaceId,
        dealId: created.id,
        fromStage: null,
        toStage: "new",
        changedBy: actor.email,
      },
    });
    return created;
  });

  return { ok: true as const, deal };
}

export async function updateDealForActor(
  actor: CrmActor,
  dealId: string,
  patch: {
    stage?: PipelineStage;
    stageNote?: string;
    title?: string;
    amount?: number;
    assignedToId?: string | null;
    tags?: string[];
    notes?: string | null;
  }
) {
  if (actor.role === "viewer") {
    return { ok: false as const, status: 403, error: "Роль viewer работает в режиме только чтение" };
  }

  const current = await prisma.deal.findUnique({
    where: { id: dealId },
    include: {
      lead: {
        select: {
          name: true,
          phone: true,
          platformUserId: true,
          attrSource: true,
          adId: true,
          campaignId: true,
          ctwaClid: true,
        },
      },
    },
  });
  if (!current || current.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Сделка не найдена" };
  }
  if (actor.role === "manager" && current.assignedToId !== actor.userId) {
    return { ok: false as const, status: 403, error: "Менеджер может изменять только свои сделки" };
  }
  if (
    actor.role === "manager" &&
    patch.assignedToId !== undefined &&
    patch.assignedToId !== current.assignedToId
  ) {
    return { ok: false as const, status: 403, error: "Только админ может переназначать ответственного" };
  }

  if (patch.stage && !PIPELINE_STAGES.includes(patch.stage)) {
    return { ok: false as const, status: 400, error: "Недопустимая стадия сделки" };
  }

  const stageChanged = Boolean(patch.stage && patch.stage !== current.stage);

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.deal.update({
      where: { id: dealId },
      data: {
        ...(patch.stage ? { stage: patch.stage } : {}),
        ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 180) } : {}),
        ...(patch.amount !== undefined && Number.isFinite(patch.amount)
          ? { amount: Number(patch.amount) }
          : {}),
        ...(patch.assignedToId !== undefined ? { assignedToId: patch.assignedToId } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags.slice(0, 20) } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
      },
    });

    if (stageChanged && patch.stage) {
      await tx.dealStageHistory.create({
        data: {
          workspaceId: actor.workspaceId,
          dealId: current.id,
          fromStage: current.stage,
          toStage: patch.stage,
          changedBy: actor.email,
          note: patch.stageNote?.trim() || null,
        },
      });
    }
    return next;
  });

  if (stageChanged && patch.stage) {
    await enqueueCrmOutboxEvent({
      workspaceId: actor.workspaceId,
      eventType: "deal.stage_changed",
      idempotencyKey: `deal-stage:${current.id}:${current.stage}:${patch.stage}:${updated.updatedAt.getTime()}`,
      payload: {
        dealId: current.id,
        fromStage: current.stage,
        toStage: patch.stage,
        changedBy: actor.email,
        amount: updated.amount,
        currency: updated.currency,
        adId: updated.adId,
        ctwaClid: updated.ctwaClid,
      },
    });
  }

  // Сумму закрытой сделки могли исправить: в аналитику нужна новая
  const wonAmountChanged = updated.stage === "won" && updated.amount !== current.amount;
  const conversionStage =
    stageChanged && (patch.stage === "qualified" || patch.stage === "won")
      ? patch.stage
      : wonAmountChanged
        ? "won"
        : null;
  const saleCancelled = stageChanged && current.stage === "won";
  if (conversionStage || saleCancelled) {
    const bridgeOn = await isWorkspaceModuleEnabled(
      actor.workspaceId,
      "cool_traffic_bridge",
      { fallback: getCoolTrafficConfig().enabled }
    );
    const capiOn = await isWorkspaceModuleEnabled(actor.workspaceId, "capi_sync", {
      fallback: false,
    });

    const ctwaClid = updated.ctwaClid || current.lead?.ctwaClid || undefined;
    const adId = updated.adId || current.lead?.adId || undefined;
    const phone = current.lead?.phone || undefined;

    if (bridgeOn && capiOn && (ctwaClid || adId || phone)) {
      const capiEventId = `deal:${current.id}:stage:${updated.stage}`;
      const conversion = {
        workspaceId: actor.workspaceId,
        target: "cool_traffic_capi" as const,
        eventType: "deal.capi_conversion",
        payload: {
          event_id: capiEventId,
          dealId: current.id,
          leadId: current.leadId,
          stage: updated.stage,
          source: updated.source || current.lead?.attrSource || "whatsapp",
          platform_user_id: current.lead?.platformUserId || phone || current.id,
          phone,
          ad_id: adId,
          campaign_id: updated.campaignId || current.lead?.campaignId || undefined,
          ctwa_clid: ctwaClid,
          value: updated.amount,
          currency: updated.currency,
        },
      };
      if (saleCancelled) {
        const key = `deal:${current.id}:sale_cancelled:${updated.updatedAt.getTime()}`;
        await enqueueCrmOutboxEvent({
          ...conversion,
          eventType: SALE_CANCELLED,
          idempotencyKey: key,
          payload: { ...conversion.payload, event_id: key },
        });
      }
      const first = conversionStage && stageChanged
        ? await enqueueCrmOutboxEvent({ ...conversion, idempotencyKey: capiEventId })
        : null;
      // Продажа уже уходила раньше: шлём её ещё раз с новой суммой. event_id тот же,
      // поэтому сервис обновит заявку, но вторую покупку в Meta не отправит.
      if (conversionStage === "won" && (!first || (!first.queued && first.id))) {
        await enqueueCrmOutboxEvent({
          ...conversion,
          idempotencyKey: `${capiEventId}:${updated.updatedAt.getTime()}`,
        });
      }
    }
  }

  // Неблокирующий триггер модуля «AI-репутация» при первом переходе сделки в «Успешно»
  if (stageChanged && patch.stage === "won") {
    try {
      await triggerReputationOnCrmDealWon({
        workspaceId: actor.workspaceId,
        dealId: updated.id,
        clientName: current.lead?.name,
        dealTitle: updated.title,
        phone: current.lead?.phone || null,
      });
    } catch {
      // Не ломаем перевод сделки в «Успешно», если модуль репутации не настроен
    }
  }

  return { ok: true as const, deal: updated };
}

/** Событие «квалифицирован» для Meta. null, если отправка выключена или клиента не по чему сопоставить. */
export async function buildQualifiedConversion(params: {
  workspaceId: string;
  deal: Pick<Deal, "id" | "source" | "adId" | "campaignId" | "ctwaClid" | "amount" | "currency">;
  lead: Pick<Lead, "phone" | "platformUserId" | "attrSource" | "adId" | "campaignId" | "ctwaClid"> | null;
  phone?: string | null;
  fallbackSource?: string;
}) {
  const { workspaceId, deal, lead } = params;
  const bridgeOn = await isWorkspaceModuleEnabled(workspaceId, "cool_traffic_bridge", {
    fallback: getCoolTrafficConfig().enabled,
  });
  const capiOn = await isWorkspaceModuleEnabled(workspaceId, "capi_sync", { fallback: false });
  const ctwaClid = deal.ctwaClid || lead?.ctwaClid || undefined;
  const adId = deal.adId || lead?.adId || undefined;
  const phone = lead?.phone || params.phone || undefined;
  if (!bridgeOn || !capiOn || !(ctwaClid || adId || phone)) return null;

  const eventId = `deal:${deal.id}:stage:qualified`;
  return {
    workspaceId,
    target: "cool_traffic_capi" as const,
    eventType: "deal.capi_conversion",
    idempotencyKey: eventId,
    payload: {
      event_id: eventId,
      dealId: deal.id,
      stage: "qualified",
      source: deal.source || lead?.attrSource || params.fallbackSource || "whatsapp",
      platform_user_id: lead?.platformUserId || phone || deal.id,
      phone,
      ad_id: adId,
      campaign_id: deal.campaignId || lead?.campaignId || undefined,
      ctwa_clid: ctwaClid,
      value: deal.amount,
      currency: deal.currency,
    },
  };
}

/**
 * Автоматическая идемпотентная квалификация открытой сделки по сигналу AI-продавца.
 * Переводит только стадии new / in_progress → qualified, не откатывает won/lost/qualified
 * и ставит событие cool_traffic_capi с тем же ключом deal:<id>:stage:qualified (без дублей).
 */
export async function autoQualifyCrmDealByChannel(input: {
  workspaceId?: string;
  channel: "whatsapp" | "wazzup" | "instagram";
  /** Заявка чата, если известна: тогда поиск по каналу и телефону не нужен */
  leadId?: string;
  platformUserId?: string;
  phone?: string;
  reason?: string;
}): Promise<{
  ok: true;
  updated: boolean;
  dealId?: string;
  capiQueued?: boolean;
}> {
  const workspaceId = (input.workspaceId || "default").trim() || "default";
  const channel: AgentChannel = input.channel;
  const platformUserId = input.platformUserId?.trim() || null;
  const phone = normalizePhoneDigits(input.phone) || input.phone?.trim() || null;

  const orConditions: Prisma.LeadWhereInput[] = [];
  if (input.leadId) {
    orConditions.push({ id: input.leadId });
  } else if (channel && platformUserId) {
    orConditions.push({ channel, platformUserId });
  }
  if (phone && !input.leadId) {
    orConditions.push({ phone });
  }
  if (orConditions.length === 0) {
    return { ok: true, updated: false };
  }

  const lead = await prisma.lead.findFirst({
    where: {
      workspaceId,
      OR: orConditions,
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      phone: true,
      platformUserId: true,
      attrSource: true,
      adId: true,
      campaignId: true,
      ctwaClid: true,
    },
  });
  if (!lead) {
    return { ok: true, updated: false };
  }

  const deal = await prisma.deal.findFirst({
    where: {
      workspaceId,
      leadId: lead.id,
      stage: { in: ["new", "in_progress"] },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!deal) {
    return { ok: true, updated: false };
  }

  const note = input.reason?.trim().slice(0, 500) || "Автоквалификация AI-продавцом";

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.deal.update({
      where: { id: deal.id },
      data: { stage: "qualified" },
    });
    await tx.dealStageHistory.create({
      data: {
        workspaceId,
        dealId: deal.id,
        fromStage: deal.stage,
        toStage: "qualified",
        changedBy: "ai_sales_agent",
        note,
      },
    });
    if (lead.status === "NEW" || lead.status === "CONTACTED") {
      await tx.lead.update({
        where: { id: lead.id },
        data: { status: "QUALIFIED" },
      });
    }
    return next;
  });

  await enqueueCrmOutboxEvent({
    workspaceId,
    eventType: "deal.stage_changed",
    idempotencyKey: `deal-stage:${deal.id}:${deal.stage}:qualified:${updated.updatedAt.getTime()}`,
    payload: {
      dealId: deal.id,
      fromStage: deal.stage,
      toStage: "qualified",
      changedBy: "ai_sales_agent",
      amount: updated.amount,
      currency: updated.currency,
      adId: updated.adId,
      ctwaClid: updated.ctwaClid,
    },
  });

  const conversion = await buildQualifiedConversion({ workspaceId, deal: updated, lead, phone, fallbackSource: input.channel });
  if (conversion) await enqueueCrmOutboxEvent(conversion);
  const capiQueued = Boolean(conversion);

  return { ok: true, updated: true, dealId: deal.id, capiQueued };
}

export async function exportDealsCsvForActor(actor: CrmActor, filters: DealListFilters = {}): Promise<string> {
  const deals = await listDealsForActor(actor, filters);
  const header = [
    "deal_id",
    "created_at",
    "stage",
    "title",
    "amount",
    "currency",
    "lead_name",
    "phone",
    "source",
    "ad_id",
    "campaign_id",
    "ctwa_clid",
    "assigned_to",
  ].join(",");

  const rows = deals.map((d) =>
    [
      d.id,
      d.createdAt.toISOString(),
      d.stage,
      d.title,
      d.amount,
      d.currency,
      d.lead.name,
      d.lead.phone || "",
      d.source || "",
      d.adId || "",
      d.campaignId || "",
      d.ctwaClid || "",
      d.assignedToId || "",
    ]
      .map(sanitizeCsvCell)
      .join(",")
  );

  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export async function enqueueTaskCalendarSyncIfEnabled(
  workspaceId: string,
  task: {
    id: string;
    title: string;
    dueAt: Date | null;
    completed: boolean;
    externalCalendarEventId: string | null;
    updatedAt: Date;
  },
  deleted = false
) {
  const calEnabled = await isWorkspaceModuleEnabled(
    workspaceId,
    "google_calendar_sync",
    { fallback: false }
  );
  if (!calEnabled) return;
  const calCfg = await getWorkspaceModuleConfig(workspaceId, "google_calendar_sync");
  if (calCfg?.syncTasks === false) return;

  const start = task.dueAt ?? new Date(Date.now() + 60 * 60 * 1000);
  const end = new Date(start.getTime() + 30 * 60 * 1000);

  await enqueueCrmOutboxEvent({
    workspaceId,
    target: "google_calendar",
    eventType: "crm_task_sync",
    idempotencyKey: `crm-task:${task.id}:${task.updatedAt.getTime()}:${deleted ? "del" : "up"}`,
    payload: {
      taskId: task.id,
      summary: task.title,
      startIso: start.toISOString(),
      endIso: end.toISOString(),
      completed: task.completed,
      deleted,
      externalCalendarEventId: task.externalCalendarEventId,
    },
  });
}

export async function createCrmTaskForActor(
  actor: CrmActor,
  input: {
    title: string;
    dealId?: string;
    leadId?: string;
    dueAt?: string;
    assignedToId?: string | null;
  }
) {
  if (actor.role === "viewer") {
    return { ok: false as const, status: 403, error: "Роль viewer не может создавать задачи" };
  }

  let dueDate: Date | null = null;
  if (input.dueAt) {
    dueDate = new Date(input.dueAt);
    if (Number.isNaN(dueDate.getTime())) {
      return { ok: false as const, status: 400, error: "Некорректная дата dueAt" };
    }
  }

  const dealId = input.dealId?.trim() || null;
  if (dealId) {
    const deal = await prisma.deal.findUnique({ where: { id: dealId } });
    if (!deal || deal.workspaceId !== actor.workspaceId) {
      return { ok: false as const, status: 404, error: "Сделка не найдена" };
    }
    if (actor.role === "manager" && deal.assignedToId !== actor.userId) {
      return { ok: false as const, status: 403, error: "Нет доступа к чужой сделке" };
    }
  }

  const leadId = input.leadId?.trim() || null;
  if (leadId) {
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead || lead.workspaceId !== actor.workspaceId) {
      return { ok: false as const, status: 404, error: "Лид не найден" };
    }
  }

  const assignedToId =
    actor.role === "manager" ? actor.userId : input.assignedToId ?? actor.userId;

  if (assignedToId && assignedToId !== actor.userId) {
    const assignee = await prisma.tenantUser.findFirst({
      where: { id: assignedToId, workspaceId: actor.workspaceId, active: true },
      select: { id: true },
    });
    if (!assignee) {
      return { ok: false as const, status: 404, error: "Исполнитель не найден в workspace" };
    }
  }

  const task = await prisma.crmTask.create({
    data: {
      workspaceId: actor.workspaceId,
      dealId,
      leadId,
      title: input.title.trim().slice(0, 200),
      dueAt: dueDate,
      assignedToId,
    },
  });

  await enqueueTaskCalendarSyncIfEnabled(actor.workspaceId, task, false);
  return { ok: true as const, task };
}

export async function listCrmTasksForActor(
  actor: CrmActor,
  filters?: {
    status?: string | null;
    assignedToId?: string | null;
    dealId?: string | null;
  }
) {
  const now = new Date();
  const where: Record<string, unknown> = {
    workspaceId: actor.workspaceId,
  };

  if (actor.role === "manager") {
    where.assignedToId = actor.userId;
  } else if (filters?.assignedToId) {
    where.assignedToId =
      filters.assignedToId === "unassigned" ? null : filters.assignedToId;
  }

  if (filters?.dealId) {
    where.dealId = filters.dealId;
  }

  if (filters?.status === "done") {
    where.completed = true;
  } else if (filters?.status === "open") {
    where.completed = false;
  } else if (filters?.status === "overdue") {
    where.completed = false;
    where.dueAt = { lt: now };
  }

  const [tasks, users] = await Promise.all([
    prisma.crmTask.findMany({
      where: where as never,
      orderBy: [{ completed: "asc" }, { dueAt: "asc" }, { createdAt: "desc" }],
      take: 200,
    }),
    prisma.tenantUser.findMany({
      where: { workspaceId: actor.workspaceId, active: true },
      select: { id: true, name: true, email: true, telegramUsername: true },
    }),
  ]);

  const userMap = new Map(users.map((u) => [u.id, u]));
  return tasks.map((t) => ({
    ...t,
    assignee: t.assignedToId ? userMap.get(t.assignedToId) ?? null : null,
  }));
}

export async function updateCrmTaskForActor(
  actor: CrmActor,
  taskId: string,
  patch: {
    title?: string;
    completed?: boolean;
    dueAt?: string | null;
    assignedToId?: string | null;
  }
) {
  if (actor.role === "viewer") {
    return { ok: false as const, status: 403, error: "Роль viewer не может изменять задачи" };
  }
  const current = await prisma.crmTask.findUnique({ where: { id: taskId } });
  if (!current || current.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Задача не найдена" };
  }
  if (actor.role === "manager" && current.assignedToId !== actor.userId) {
    return { ok: false as const, status: 403, error: "Нет доступа к чужой задаче" };
  }

  let nextDueAt: Date | null | undefined = undefined;
  if (patch.dueAt !== undefined) {
    if (patch.dueAt === null || patch.dueAt === "") {
      nextDueAt = null;
    } else {
      const parsed = new Date(patch.dueAt);
      if (Number.isNaN(parsed.getTime())) {
        return { ok: false as const, status: 400, error: "Некорректная дата dueAt" };
      }
      nextDueAt = parsed;
    }
  }

  const nextAssignedToId =
    actor.role === "admin" && patch.assignedToId !== undefined
      ? patch.assignedToId
      : undefined;

  if (nextAssignedToId) {
    const assignee = await prisma.tenantUser.findFirst({
      where: { id: nextAssignedToId, workspaceId: actor.workspaceId, active: true },
      select: { id: true },
    });
    if (!assignee) {
      return { ok: false as const, status: 404, error: "Исполнитель не найден в workspace" };
    }
  }

  const task = await prisma.crmTask.update({
    where: { id: taskId },
    data: {
      ...(patch.title !== undefined ? { title: patch.title.trim().slice(0, 200) } : {}),
      ...(patch.completed !== undefined ? { completed: patch.completed } : {}),
      ...(nextDueAt !== undefined
        ? {
            dueAt: nextDueAt,
            lastReminderSentAt: null,
            escalationSentAt: null,
          }
        : {}),
      ...(nextAssignedToId !== undefined ? { assignedToId: nextAssignedToId } : {}),
    },
  });

  await enqueueTaskCalendarSyncIfEnabled(actor.workspaceId, task, false);
  return { ok: true as const, task };
}

export async function deleteCrmTaskForActor(actor: CrmActor, taskId: string) {
  if (actor.role === "viewer") {
    return { ok: false as const, status: 403, error: "Роль viewer не может удалять задачи" };
  }
  const current = await prisma.crmTask.findUnique({ where: { id: taskId } });
  if (!current || current.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Задача не найдена" };
  }
  if (actor.role === "manager" && current.assignedToId !== actor.userId) {
    return { ok: false as const, status: 403, error: "Нет доступа к чужой задаче" };
  }

  await enqueueTaskCalendarSyncIfEnabled(actor.workspaceId, current, true);
  await prisma.crmTask.delete({ where: { id: taskId } });
  return { ok: true as const };
}

export async function deleteDealForActor(actor: CrmActor, dealId: string) {
  if (actor.role === "viewer") {
    return { ok: false as const, status: 403, error: "Роль viewer не может удалять сделки" };
  }
  const current = await prisma.deal.findUnique({
    where: { id: dealId },
  });
  if (!current || current.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Сделка не найдена" };
  }
  if (actor.role === "manager" && current.assignedToId !== actor.userId) {
    return { ok: false as const, status: 403, error: "Нет доступа к чужой сделке" };
  }

  const tasks = await prisma.crmTask.findMany({
    where: { dealId, workspaceId: actor.workspaceId },
  });
  for (const t of tasks) {
    if (t.externalCalendarEventId) {
      await enqueueTaskCalendarSyncIfEnabled(actor.workspaceId, t, true);
    }
  }

  await prisma.$transaction([
    prisma.crmTask.deleteMany({ where: { dealId } }),
    prisma.dealStageHistory.deleteMany({ where: { dealId } }),
    prisma.deal.delete({ where: { id: dealId } }),
  ]);
  return { ok: true as const };
}
