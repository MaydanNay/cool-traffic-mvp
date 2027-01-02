import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { SALE_CANCELLED, enqueueCrmOutboxEvent } from "@/lib/integrations/outbox";

export type ExternalStage = "won" | "qualified" | "lost" | "in_progress";

export type ExternalDealChange = {
  workspaceId: string;
  system: "amocrm" | "bitrix24";
  dealId: string;
  /** null: статус не сопоставлен ни с одной стадией. */
  stage: ExternalStage | null;
  statusId?: string;
  pipelineId?: string;
  /** Прежние статус и воронка, если CRM их прислала. */
  previousStatusId?: string;
  previousPipelineId?: string;
  /** У клиента свой этап «Успешно» (wonStatusIds / wonStageIds). */
  hasCustomWon?: boolean;
  value?: number;
  phone?: string;
  ctwaClid?: string;
  /** Время изменения в самой CRM, секунды. */
  modifiedAt?: number;
  /** false: правка полей без смены статуса. Давно закрытую сделку она не должна превратить в новую продажу. */
  statusChanged: boolean;
};

const shared = globalThis as unknown as {
  externalDealLocks?: Map<string, Promise<unknown>>;
  externalDealSeen?: Map<string, number>;
};
const locks = (shared.externalDealLocks ??= new Map());
/** Время последнего обработанного вебхука по сделке: соседние вебхуки могут прийти в обратном порядке. */
const seen = (shared.externalDealSeen ??= new Map());
const SEEN_MAX = 5_000;

/**
 * Обрабатывает вебхуки одной сделки строго по очереди. CRM присылает их почти одновременно,
 * и без этого «отказ» не увидел бы ещё не записанную продажу.
 */
export async function withExternalDealLock<T>(
  workspaceId: string,
  system: string,
  dealId: string,
  run: () => Promise<T>
): Promise<T> {
  const key = `${system}:${workspaceId}:${dealId}`;
  const previous = locks.get(key) ?? Promise.resolve();
  const current = previous.then(run, run);
  locks.set(key, current);
  try {
    return await current;
  } finally {
    if (locks.get(key) === current) locks.delete(key);
  }
}

/** Встроенный этап «Успешно»: 142 в amoCRM, WON и C<воронка>:WON в Битрикс24. */
export function isFinalWonStatus(statusId: string | undefined): boolean {
  return statusId === "142" || /^(C\d+:)?WON$/i.test(statusId ?? "");
}

/** Встроенный этап отказа: 143 в amoCRM, LOSE и APOLOGY в Битрикс24. */
export function isFinalLostStatus(statusId: string | undefined): boolean {
  return statusId === "143" || /^(C\d+:)?(LOSE|APOLOGY)$/i.test(statusId ?? "");
}

export function parseStage(raw: string): ExternalStage | null {
  return raw === "won" || raw === "qualified" || raw === "lost" || raw === "in_progress" ? raw : null;
}

/** Сумма из вебхука. undefined: сумму не прислали, 0: её обнулили. */
export function parseAmount(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || String(raw).trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Ставит в очередь продажу, исправление суммы или отмену продажи из внешней CRM.
 * Прошлое состояние сделки берётся из последнего события о ней в самой очереди.
 * Вызывать внутри withExternalDealLock.
 */
export async function recordExternalDeal(change: ExternalDealChange): Promise<{
  queued: boolean;
  stage: ExternalStage | null;
  idempotencyKey?: string;
}> {
  const { workspaceId, system, dealId, statusId, pipelineId } = change;
  const prefix = `${system}:${workspaceId}:${dealId}:`;
  const row = await prisma.crmOutbox.findFirst({
    where: {
      workspaceId,
      target: "cool_traffic_capi",
      idempotencyKey: { startsWith: prefix },
      eventType: { in: ["purchase", SALE_CANCELLED] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { payload: true },
  });
  const last = row ? ((row.payload ?? {}) as Record<string, unknown>) : null;
  const wasWon = last?.stage === "won";

  // CRM повторяет недоставленные вебхуки, и старый может прийти после нового
  if (change.modifiedAt) {
    const known = Math.max(seen.get(prefix) ?? 0, typeof last?.modified_at === "number" ? last.modified_at : 0);
    if (change.modifiedAt < known) return { queued: false, stage: null };
    // Правка полей закрытой сделки не записывается, поэтому опоздавшее «успешно» из-за неё не отбрасываем
    if (change.statusChanged || (statusId && change.stage !== "won")) {
      if (seen.size >= SEEN_MAX) seen.clear();
      seen.set(prefix, change.modifiedAt);
    }
  }

  // У продаж, записанных до появления отмены, статуса нет: берём прежний из вебхука. Если неизвестен
  // и он, а своего этапа «Успешно» у клиента нет, продажа могла быть только на встроенном
  const wonStatus = str(last?.status_id) ?? change.previousStatusId;
  const wonPipeline = str(last?.pipeline_id) ?? change.previousPipelineId;
  const wasFinal = wonStatus ? isFinalWonStatus(wonStatus) : !change.hasCustomWon;

  let stage = change.stage;
  if (!stage && wasWon) {
    if (!statusId) {
      if (change.value !== undefined) stage = "won";
    } else if (
      wasFinal &&
      statusId !== wonStatus &&
      (!pipelineId || !wonPipeline || pipelineId === wonPipeline)
    ) {
      // Ушла с последнего этапа той же воронки, значит продажу вернули в работу.
      // Переход в другую воронку (например, обслуживание) продажу не отменяет.
      stage = "in_progress";
    }
  }
  if (!stage) return { queued: false, stage: null };

  // По телефону находится заявка с рекламой. Номер первой продажи не меняем, иначе она посчитается дважды
  const phone = str(last?.phone) || change.phone;
  const ctwaClid = str(last?.ctwa_clid) || change.ctwaClid;
  const base = {
    source: "crm",
    platform_user_id: `${system}:${dealId}`,
    phone,
    ...(ctwaClid ? { ctwa_clid: ctwaClid } : {}),
    currency: "KZT",
    status_id: statusId,
    pipeline_id: pipelineId,
    modified_at: change.modifiedAt,
  };
  const enqueue = async (
    eventType: string,
    idempotencyKey: string,
    payload: Record<string, unknown>,
    recordOnly = false
  ) => {
    const res = await enqueueCrmOutboxEvent({
      workspaceId,
      target: "cool_traffic_capi",
      eventType,
      idempotencyKey,
      payload: { ...base, ...payload },
      recordOnly,
    });
    return { queued: res.queued, stage, idempotencyKey };
  };

  if (stage === "won") {
    if (!last && !change.statusChanged) return { queued: false, stage };
    const value = change.value ?? (wasWon ? parseAmount(last?.value) : undefined) ?? 0;
    const same =
      wasWon &&
      value === last?.value &&
      phone === str(last?.phone) &&
      ctwaClid === str(last?.ctwa_clid) &&
      (!statusId || statusId === last?.status_id) &&
      (!pipelineId || pipelineId === last?.pipeline_id);
    if (same) return { queued: false, stage };
    return enqueue("purchase", last ? `${prefix}won:${crypto.randomUUID()}` : `${prefix}won`, {
      event_id: `${prefix}won`,
      stage,
      value,
      status_id: statusId ?? last?.status_id,
      pipeline_id: pipelineId ?? last?.pipeline_id,
    });
  }

  // Отказ без продажи только запоминаем: недоставленное «успешно» amoCRM может повторить позже
  if (stage === "lost" && !wasWon && change.modifiedAt && system === "amocrm") {
    if (change.modifiedAt !== last?.modified_at) {
      await enqueue(SALE_CANCELLED, `${prefix}lost:${change.modifiedAt}`, { stage, value: 0 }, true);
    }
    return { queued: false, stage };
  }

  const cancelled = wasWon
    ? await enqueue(SALE_CANCELLED, `${prefix}sale_cancelled:${crypto.randomUUID()}`, { stage, value: 0 })
    : null;
  if (stage === "qualified" && change.statusChanged) {
    const key = `${prefix}qualified`;
    const res = await enqueue("qualified_lead", key, { event_id: key, stage, value: 0 });
    return cancelled ?? res;
  }
  return cancelled ?? { queued: false, stage };
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}
