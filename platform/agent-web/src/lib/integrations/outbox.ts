import crypto from "node:crypto";
import {
  getCoolTrafficConfig,
  sendEventToCoolTraffic,
  type CoolTrafficWaIgEvent,
} from "@/lib/integrations/meta/cool-traffic-client";
import {
  getGoogleServiceAccountAccessToken,
  invalidateGoogleServiceAccountToken,
  resolveGoogleServiceAccountCreds,
  type GoogleServiceAccountCreds,
} from "@/lib/integrations/google/service-account";
import { fetchAmoDealPhone } from "@/lib/integrations/crm/amo-contact";
import { prisma } from "@/lib/prisma";
import {
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

export type CrmOutboxTarget =
  | "1c"
  | "bitrix24"
  | "kaspi"
  | "archive"
  | "webhook"
  | "cool_traffic_capi"
  | "google_calendar";

export type CrmOutboxEvent = {
  id: string;
  workspaceId: string;
  target: CrmOutboxTarget;
  eventType: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  attempts: number;
  createdAt?: Date;
};

export type CrmIntegrationAdapter = {
  target: CrmOutboxTarget;
  send: (
    event: CrmOutboxEvent
  ) => Promise<{ ok: boolean; skipped?: boolean; error?: string }>;
};

const adapters = new Map<CrmOutboxTarget, CrmIntegrationAdapter>();

/** Регистрирует адаптер для внешней учётной/CRM-системы (1С, Bitrix24, Kaspi и др.). */
export function registerCrmIntegrationAdapter(adapter: CrmIntegrationAdapter): void {
  adapters.set(adapter.target, adapter);
}

function sha256Hex(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const digits = raw.replace(/\D/g, "");
  if (!digits) return undefined;
  const norm = digits.length === 11 && digits.startsWith("8") ? `7${digits.slice(1)}` : digits;
  return crypto.createHash("sha256").update(norm).digest("hex");
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** Каналы, которые понимает cool-traffic-mvp. Остальные, например ручные сделки, считаются WhatsApp. */
function coolTrafficSource(raw: unknown): CoolTrafficWaIgEvent["source"] {
  return raw === "instagram" || raw === "web" || raw === "meta_leadgen" || raw === "crm" ? raw : "whatsapp";
}

/** Сделку вернули из «Успешно»: доход от неё надо убрать из рекламы. */
export const SALE_CANCELLED = "deal.sale_cancelled";

/** После этого срока отправляем и без телефона: иначе продажа совсем не попадёт в отчёт. */
const PHONE_WAIT_MS = 6 * 24 * 60 * 60_000;

/**
 * Телефон клиента по сделке из внешней CRM: по нему продажа привязывается к рекламе. Берём тот, с которым
 * сделка ушла впервые, даже если контакт с тех пор изменили: с другим номером продажа посчиталась бы дважды.
 * amoCRM телефон в вебхуке не присылает, поэтому читаем его из аккаунта и запоминаем в событии.
 */
async function resolveExternalPhone(
  event: CrmOutboxEvent,
  externalId: string,
  mayFetch: boolean
): Promise<{ ok: true; phone?: string; ctwaClid?: string } | { ok: false; error: string }> {
  try {
    const rows = await prisma.crmOutbox.findMany({
      where: {
        workspaceId: event.workspaceId,
        target: "cool_traffic_capi",
        payload: { path: ["platform_user_id"], equals: externalId },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { payload: true },
    });
    const known =
      rows.map((row) => str((row.payload as Record<string, unknown> | null)?.phone)).find(Boolean) ??
      str(event.payload.phone);
    const knownCtwa =
      rows.map((row) => str((row.payload as Record<string, unknown> | null)?.ctwa_clid)).find(Boolean) ??
      str(event.payload.ctwa_clid);
    // Телефон мог сохраниться без метки клика (прислан в вебхуке или записан раньше): читаем amoCRM ещё один раз
    const wasRead = rows.some((row) => (row.payload as Record<string, unknown> | null)?.amo_read === true);
    if (!mayFetch || !externalId.startsWith("amocrm:") || (known && (knownCtwa || wasRead))) {
      return { ok: true, phone: known, ctwaClid: knownCtwa };
    }

    const res = await fetchAmoDealPhone(event.workspaceId, externalId.slice("amocrm:".length));
    if (!res.ok) {
      // С телефоном продажа уже привяжется к рекламе, из-за одной метки её не задерживаем
      if (known) return { ok: true, phone: known, ctwaClid: knownCtwa };
      const age = Date.now() - (event.createdAt ?? new Date()).getTime();
      return age > PHONE_WAIT_MS ? { ok: true, ctwaClid: knownCtwa } : res;
    }
    const nextCtwa = knownCtwa || res.ctwaClid;
    const phone = known || res.phone;
    if (phone || nextCtwa) {
      await prisma.crmOutbox.update({
        where: { id: event.id },
        data: {
          payload: {
            ...event.payload,
            ...(phone ? { phone } : {}),
            ...(nextCtwa ? { ctwa_clid: nextCtwa } : {}),
            // Без доступа чтения не было: после его настройки метку ещё можно найти
            ...(res.noAccess ? {} : { amo_read: true }),
          } as never,
        },
      });
    }
    return { ok: true, phone, ctwaClid: nextCtwa };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Адаптер доставки CRM-конверсий (qualified / won) и отмен продаж в cool-traffic-mvp. */
registerCrmIntegrationAdapter({
  target: "cool_traffic_capi",
  async send(event) {
    const cfg = getCoolTrafficConfig();
    const bridgeOn = await isWorkspaceModuleEnabled(
      event.workspaceId,
      "cool_traffic_bridge",
      { fallback: cfg.enabled }
    );
    const capiOn = await isWorkspaceModuleEnabled(event.workspaceId, "capi_sync", {
      fallback: false,
    });

    if (!bridgeOn || !capiOn) {
      return {
        ok: true,
        skipped: true,
        error: "Модуль cool_traffic_bridge или capi_sync выключен для тенанта",
      };
    }

    const moduleCfg = await getWorkspaceModuleConfig(
      event.workspaceId,
      "cool_traffic_bridge"
    );
    const configuredProjectId =
      typeof moduleCfg?.project_id === "string" && moduleCfg.project_id.trim()
        ? moduleCfg.project_id.trim()
        : cfg.projectId || event.workspaceId;

    const p = event.payload;
    const source = coolTrafficSource(p.source);
    const phone = str(p.phone);
    const base = {
      project_id: configuredProjectId,
      source,
      platform_user_id: str(p.platform_user_id) ?? event.id,
      phone,
      phone_hash: sha256Hex(phone),
    };
    const post = async (
      body: Omit<CoolTrafficWaIgEvent, keyof typeof base | "timestamp">
    ): Promise<{ ok: boolean; skipped?: boolean; error?: string }> => {
      const res = await sendEventToCoolTraffic(
        // Дата самого события, а не отправки: после долгого сбоя продажа не должна попасть в другой период
        { ...base, ...body, timestamp: (event.createdAt ?? new Date()).toISOString() },
        {
          workspaceId: event.workspaceId,
          maxAttempts: 1,
          config: {
            ...cfg,
            enabled: true,
          },
        }
      );
      if (res.skipped) return { ok: true, skipped: true };
      return res.ok ? { ok: true } : { ok: false, error: res.error || `HTTP ${res.status ?? 500}` };
    };

    const cancelling = event.eventType === SALE_CANCELLED;
    const dealId = str(p.dealId);
    // Сделка из amoCRM или Битрикс24: у нас её нет, состояние видно только по событиям в очереди
    const externalId = !dealId && p.source === "crm" ? str(p.platform_user_id) : undefined;
    let resolvedCtwaClid = str(p.ctwa_clid);
    if (externalId) {
      const found = await resolveExternalPhone(event, externalId, !cancelling);
      if (!found.ok) return found;
      base.phone = found.phone;
      base.phone_hash = sha256Hex(found.phone);
      resolvedCtwaClid = resolvedCtwaClid || found.ctwaClid;
    }
    if ((!dealId && !externalId) || (!cancelling && p.stage !== "won")) {
      return post({
        event_id: str(p.event_id) ?? event.idempotencyKey,
        event_type: p.stage === "won" ? "purchase" : "qualified_lead",
        stage: str(p.stage),
        value: typeof p.value === "number" ? p.value : undefined,
        currency: str(p.currency),
        ad_id: str(p.ad_id),
        campaign_id: str(p.campaign_id),
        ctwa_clid: resolvedCtwaClid,
      });
    }

    // Продажу и отмену отправляем по состоянию сделок на момент отправки, а не по событию:
    // пока оно ждало в очереди, сделку могли исправить, вернуть или закрыть снова.
    const findExternalSales = (field: "platform_user_id" | "phone", value: string) =>
      prisma.crmOutbox.findMany({
        where: {
          workspaceId: event.workspaceId,
          target: "cool_traffic_capi",
          eventType: { in: ["purchase", SALE_CANCELLED] },
          payload: { path: [field], equals: value },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { payload: true },
      });
    const readExternalSale = async () => {
      const ownRows = await findExternalSales("platform_user_id", externalId ?? "");
      const rows = [...ownRows, ...(base.phone ? await findExternalSales("phone", base.phone) : [])];
      // Последнее событие по каждой сделке этого клиента и есть её текущее состояние
      const latest = new Map<string, Record<string, unknown>>();
      for (const row of rows) {
        const item = (row.payload ?? {}) as Record<string, unknown>;
        const id = str(item.platform_user_id);
        if (id && item.source === "crm" && !item.dealId && !latest.has(id)) latest.set(id, item);
      }
      const own = latest.get(externalId ?? "");
      const sale = own?.stage === "won" ? own : [...latest.values()].find((item) => item.stage === "won");
      return {
        own: own ? { stage: str(own.stage) } : undefined,
        sale: sale && {
          eventId: str(sale.event_id) ?? event.idempotencyKey,
          amount: typeof sale.value === "number" ? sale.value : 0,
          currency: str(sale.currency),
          adId: str(sale.ad_id),
          campaignId: str(sale.campaign_id),
          // Метку этой сделки не приписываем другой сделке того же клиента
          ctwaClid: str(sale.ctwa_clid) || (sale === own ? resolvedCtwaClid : undefined),
        },
        key: JSON.stringify(sale ?? own?.stage ?? null),
      };
    };
    const readDealSale = async () => {
      const deals = await prisma.deal.findMany({
        where: {
          workspaceId: event.workspaceId,
          OR: [{ id: dealId }, ...(str(p.leadId) ? [{ leadId: str(p.leadId), stage: "won" as const }] : [])],
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          stage: true,
          amount: true,
          currency: true,
          source: true,
          adId: true,
          campaignId: true,
          ctwaClid: true,
          lead: { select: { attrSource: true, adId: true, campaignId: true, ctwaClid: true } },
        },
      });
      const own = deals.find((deal) => deal.id === dealId);
      // Заявка в аналитике одна на клиента и канал: после отмены показываем другую его успешную сделку
      const sale =
        own?.stage === "won"
          ? own
          : deals.find((deal) => deal.stage === "won" && coolTrafficSource(deal.source || deal.lead?.attrSource) === source);
      return {
        own: own ? { stage: own.stage as string } : undefined,
        sale: sale && {
          eventId: `deal:${sale.id}:stage:won`,
          amount: sale.amount,
          currency: sale.currency,
          adId: sale.adId || sale.lead?.adId || undefined,
          campaignId: sale.campaignId || sale.lead?.campaignId || undefined,
          ctwaClid: sale.ctwaClid || sale.lead?.ctwaClid || undefined,
        },
        key: JSON.stringify(sale ?? own?.stage ?? null),
      };
    };
    const readSale = externalId ? readExternalSale : readDealSale;

    try {
      let state = await readSale();
      if (cancelling && state.own?.stage === "won") {
        return { ok: true, skipped: true, error: "Сделка снова в стадии «Успешно»" };
      }
      if (!cancelling && state.own?.stage !== "won") {
        return { ok: true, skipped: true, error: "Сделка удалена или уже не в стадии «Успешно»" };
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const { own, sale, key } = state;
        const res = await post(
          sale
            ? {
                event_id: sale.eventId,
                event_type: "purchase",
                stage: "won",
                value: sale.amount,
                currency: sale.currency,
                ad_id: sale.adId,
                campaign_id: sale.campaignId,
                ctwa_clid: sale.ctwaClid,
              }
            : {
                event_id: `deal:${dealId ?? externalId}:sale_cancelled:${Date.now()}:${attempt}`,
                event_type: "sale_cancelled",
                stage: own?.stage ?? str(p.stage),
              }
        );
        if (!res.ok || res.skipped) return res;
        // Сделку поменяли, пока шёл запрос: её событие могло дойти раньше нашего, поэтому досылаем свежее
        state = await readSale();
        if (state.key === key) return res;
        // Удаление закрытой сделки доход не убирает
        if (!cancelling && !state.own) return res;
      }
      return { ok: false, error: "Сделка меняется во время отправки, повторим позже" };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
});

/** Каркас адаптера для внешних систем (1С, Bitrix24, Kaspi, архивы) с чтением WorkspaceModule.config. */
function createConfiguredIntegrationAdapter(
  target: Exclude<CrmOutboxTarget, "cool_traffic_capi" | "webhook">
): CrmIntegrationAdapter {
  const moduleKey = `integration_${target}`;
  return {
    target,
    async send(event) {
      const cfg = await getWorkspaceModuleConfig(event.workspaceId, moduleKey);
      const endpointUrl =
        typeof cfg?.endpoint_url === "string"
          ? cfg.endpoint_url.trim()
          : typeof cfg?.webhook_url === "string"
            ? cfg.webhook_url.trim()
            : "";

      if (!endpointUrl) {
        return {
          ok: true,
          skipped: true,
          error: `Per-tenant config (${moduleKey}) не настроен`,
        };
      }

      try {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "X-Idempotency-Key": event.idempotencyKey,
          "X-Workspace-Id": event.workspaceId,
        };
        if (typeof cfg?.api_key === "string" && cfg.api_key.trim()) {
          headers["X-API-Key"] = cfg.api_key.trim();
        }
        const res = await fetch(endpointUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({
            target,
            eventType: event.eventType,
            workspaceId: event.workspaceId,
            payload: event.payload,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        await res.body?.cancel().catch(() => {});
        return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}

registerCrmIntegrationAdapter(createConfiguredIntegrationAdapter("1c"));
registerCrmIntegrationAdapter(createConfiguredIntegrationAdapter("bitrix24"));
registerCrmIntegrationAdapter(createConfiguredIntegrationAdapter("kaspi"));
registerCrmIntegrationAdapter(createConfiguredIntegrationAdapter("archive"));

/**
 * Адаптер Google Calendar для событий crm_task_sync и standup_slot_sync.
 * Работает только при включённом google_calendar_sync и наличии per-tenant конфига (calendarId + accessToken).
 */
registerCrmIntegrationAdapter({
  target: "google_calendar",
  async send(event) {
    const enabled = await isWorkspaceModuleEnabled(
      event.workspaceId,
      "google_calendar_sync",
      { fallback: false }
    );
    if (!enabled) {
      return {
        ok: true,
        skipped: true,
        error: "Модуль google_calendar_sync выключен для тенанта",
      };
    }

    const cfg = await getWorkspaceModuleConfig(
      event.workspaceId,
      "google_calendar_sync"
    );
    const calendarId =
      typeof cfg?.calendarId === "string" ? cfg.calendarId.trim() : "";
    let accessToken =
      typeof cfg?.accessToken === "string"
        ? cfg.accessToken.trim()
        : typeof cfg?.access_token === "string"
          ? cfg.access_token.trim()
          : "";

    if (!calendarId) {
      return {
        ok: true,
        skipped: true,
        error: "Per-tenant config google_calendar_sync (calendarId) не настроен",
      };
    }

    let saCreds: GoogleServiceAccountCreds | null = null;
    if (!accessToken) {
      saCreds = resolveGoogleServiceAccountCreds(cfg);
      if (!saCreds) {
        return {
          ok: true,
          skipped: true,
          error:
            "Per-tenant config google_calendar_sync (accessToken / service_account.json) не настроен",
        };
      }
      try {
        accessToken = await getGoogleServiceAccountAccessToken(saCreds);
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const p = event.payload;
    const isTaskSync = event.eventType === "crm_task_sync";
    const isStandupSync = event.eventType === "standup_slot_sync";
    if (!isTaskSync && !isStandupSync) {
      return { ok: true, skipped: true, error: `Неизвестный eventType: ${event.eventType}` };
    }

    if (isTaskSync && cfg?.syncTasks === false) {
      return { ok: true, skipped: true, error: "syncTasks отключён в конфиге тенанта" };
    }
    if (isStandupSync && cfg?.syncStandupSlots === false) {
      return { ok: true, skipped: true, error: "syncStandupSlots отключён в конфиге тенанта" };
    }

    const baseApi = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
    const existingEventId =
      typeof p.externalCalendarEventId === "string" && p.externalCalendarEventId.trim()
        ? p.externalCalendarEventId.trim()
        : null;

    try {
      if (isTaskSync && p.deleted === true && existingEventId) {
        const delRes = await fetch(
          `${baseApi}/${encodeURIComponent(existingEventId)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${accessToken}` },
            signal: AbortSignal.timeout(10_000),
          }
        );
        await delRes.body?.cancel().catch(() => {});
        if (delRes.ok || delRes.status === 404 || delRes.status === 410) {
          return { ok: true };
        }
        if (delRes.status === 401 && saCreds) {
          invalidateGoogleServiceAccountToken(saCreds);
        }
        return { ok: false, error: `Google Calendar DELETE HTTP ${delRes.status}` };
      }

      const startIso =
        typeof p.startIso === "string" && p.startIso.trim()
          ? p.startIso.trim()
          : new Date().toISOString();
      const endIso =
        typeof p.endIso === "string" && p.endIso.trim()
          ? p.endIso.trim()
          : new Date(new Date(startIso).getTime() + 30 * 60 * 1000).toISOString();

      const eventBody = {
        summary:
          typeof p.summary === "string" && p.summary.trim()
            ? p.summary.trim().slice(0, 200)
            : isStandupSync
              ? "Планёрка отдела продаж"
              : "Задача CRM",
        description:
          typeof p.description === "string" ? p.description.slice(0, 2000) : "",
        start: { dateTime: startIso },
        end: { dateTime: endIso },
        ...(p.completed === true ? { status: "cancelled" } : {}),
      };

      const targetUrl = existingEventId
        ? `${baseApi}/${encodeURIComponent(existingEventId)}`
        : baseApi;
      const method = existingEventId ? "PATCH" : "POST";

      const res = await fetch(targetUrl, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(eventBody),
        signal: AbortSignal.timeout(10_000),
      });

      const data = (await res.json().catch(() => ({}))) as { id?: string };
      if (!res.ok) {
        if (res.status === 401 && saCreds) {
          invalidateGoogleServiceAccountToken(saCreds);
        }
        return { ok: false, error: `Google Calendar ${method} HTTP ${res.status}` };
      }

      if (isTaskSync && typeof p.taskId === "string" && data.id) {
        await prisma.crmTask
          .updateMany({
            where: { id: p.taskId, workspaceId: event.workspaceId },
            data: {
              externalCalendarEventId: data.id,
              externalCalendarId: calendarId,
            },
          })
          .catch(() => {});
      }

      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },
});

/** Базовый HTTP webhook-адаптер для внешних интеграций (читает per-tenant config или env). */
registerCrmIntegrationAdapter({
  target: "webhook",
  async send(event) {
    const cfg = await getWorkspaceModuleConfig(event.workspaceId, "integration_webhook");
    const url =
      (typeof cfg?.webhook_url === "string" && cfg.webhook_url.trim()) ||
      process.env.CRM_OUTBOX_WEBHOOK_URL?.trim();
    if (!url) return { ok: true, skipped: true };
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Idempotency-Key": event.idempotencyKey,
          "X-Workspace-Id": event.workspaceId,
        },
        body: JSON.stringify({
          eventType: event.eventType,
          workspaceId: event.workspaceId,
          payload: event.payload,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      await res.body?.cancel().catch(() => {});
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },
});

/**
 * Идемпотентно ставит событие в CrmOutbox для последующей доставки во внешние системы.
 * Повторный вызов с тем же idempotencyKey не создаёт дубль.
 */
export async function enqueueCrmOutboxEvent(params: {
  workspaceId: string;
  target?: CrmOutboxTarget;
  eventType: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  /** Только запомнить состояние, никуда не отправлять. */
  recordOnly?: boolean;
}): Promise<{ queued: boolean; id?: string }> {
  const target = params.target || "webhook";
  try {
    const existing = await prisma.crmOutbox.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
      select: { id: true },
    });
    if (existing) {
      return { queued: false, id: existing.id };
    }
    const row = await prisma.crmOutbox.create({
      data: {
        workspaceId: params.workspaceId,
        target,
        eventType: params.eventType,
        idempotencyKey: params.idempotencyKey,
        payload: params.payload as never,
        status: params.recordOnly ? "skipped" : "pending",
      },
      select: { id: true },
    });
    return { queued: true, id: row.id };
  } catch (error) {
    console.error("[crm-outbox] не удалось поставить событие", {
      eventType: params.eventType,
      workspaceId: params.workspaceId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { queued: false };
  }
}

export const MAX_OUTBOX_ATTEMPTS = 5;
const FLUSH_WAIT_MS = 3_000;

/**
 * События рекламы повторяем до 7 дней: более старые Meta не принимает. Сервис узнаёт повтор
 * по event_id, поэтому лишняя отправка безопасна. Для остальных систем число попыток прежнее.
 */
const ADS_TARGET = "cool_traffic_capi";
const ADS_RETRY_MS = 7 * 24 * 60 * 60_000;
const ADS_MAX_BACKOFF_MS = 15 * 60_000;
/** Дольше отправка не длится: значит, процесс остановили посреди неё. */
const ADS_STUCK_MS = 10 * 60_000;

/** Обрабатывает пачку pending/failed событий из CrmOutbox с экспоненциальным backoff. */
export async function processCrmOutboxBatch(opts?: {
  limit?: number;
  workspaceId?: string;
  target?: CrmOutboxTarget;
}): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
  retried: number;
  skipped: number;
}> {
  const limit = Math.min(Math.max(opts?.limit ?? 20, 1), 100);
  const now = new Date();
  const adsSince = new Date(now.getTime() - ADS_RETRY_MS);
  const rows = await prisma.crmOutbox.findMany({
    where: {
      ...(opts?.workspaceId ? { workspaceId: opts.workspaceId } : {}),
      ...(opts?.target ? { target: opts.target } : {}),
      status: { in: ["pending", "failed"] },
      AND: [
        { OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] },
        {
          OR: [
            { attempts: { lt: MAX_OUTBOX_ATTEMPTS } },
            { target: ADS_TARGET, createdAt: { gte: adsSince } },
          ],
        },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  let succeeded = 0;
  let failed = 0;
  let retried = 0;
  let skipped = 0;

  for (const row of rows) {
    const adapter = adapters.get(row.target as CrmOutboxTarget);
    if (!adapter) {
      skipped += 1;
      continue;
    }

    // Атомарный захват строки предотвращает двойную отправку при параллельном запуске cron
    const claimed = await prisma.crmOutbox.updateMany({
      where: { id: row.id, status: { in: ["pending", "failed"] } },
      data: { status: "processing" },
    });
    if (claimed.count === 0) {
      continue;
    }

    const res = await adapter.send({
      id: row.id,
      workspaceId: row.workspaceId,
      target: row.target as CrmOutboxTarget,
      eventType: row.eventType,
      idempotencyKey: row.idempotencyKey,
      payload: (row.payload as Record<string, unknown>) || {},
      attempts: row.attempts,
      createdAt: row.createdAt,
    });

    const nextAttempts = row.attempts + 1;
    if (res.ok && res.skipped) {
      skipped += 1;
      await prisma.crmOutbox.update({
        where: { id: row.id },
        data: {
          status: "skipped",
          attempts: nextAttempts,
          lastError: res.error ? res.error.slice(0, 500) : null,
          nextRetryAt: null,
        },
      });
    } else if (res.ok) {
      succeeded += 1;
      await prisma.crmOutbox.update({
        where: { id: row.id },
        data: { status: "sent", attempts: nextAttempts, lastError: null, nextRetryAt: null },
      });
    } else {
      failed += 1;
      const isAds = row.target === ADS_TARGET;
      const canRetry =
        nextAttempts < MAX_OUTBOX_ATTEMPTS || (isAds && row.createdAt >= adsSince);
      if (canRetry) retried += 1;
      const backoffMs = Math.min(
        isAds ? ADS_MAX_BACKOFF_MS : 300_000,
        5_000 * 2 ** (nextAttempts - 1)
      );
      await prisma.crmOutbox.update({
        where: { id: row.id },
        data: {
          status: "failed",
          attempts: nextAttempts,
          lastError: (res.error || "Unknown error").slice(0, 500),
          nextRetryAt: canRetry ? new Date(Date.now() + backoffMs) : null,
        },
      });
    }
  }

  return { processed: rows.length, succeeded, failed, retried, skipped };
}

/**
 * Отправляет очередь сразу после действия в CRM, но держит ответ не дольше 3 секунд: внешний сервис
 * мог зависнуть. Отправка при этом продолжается, а что не дошло, повторит outbox-worker.
 */
export async function flushCrmOutbox(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    processCrmOutboxBatch({ limit: 10 }).catch(() => {}),
    new Promise((resolve) => {
      timer = setTimeout(resolve, FLUSH_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * После правки задачи ждём календарь до конца: он возвращает номер события, без которого следующая
 * правка создала бы дубль. Остальные системы здесь не ждём, их события отправит outbox-worker.
 */
export async function flushCalendarOutbox(): Promise<void> {
  await processCrmOutboxBatch({ limit: 5, target: "google_calendar" }).catch(() => {});
}

/** Возвращает в очередь события рекламы, отправка которых оборвалась вместе с процессом. */
export async function releaseStuckAdsEvents(): Promise<void> {
  await prisma.crmOutbox.updateMany({
    where: {
      target: ADS_TARGET,
      status: "processing",
      updatedAt: { lt: new Date(Date.now() - ADS_STUCK_MS) },
    },
    data: { status: "failed", nextRetryAt: null },
  });
}

/** Перепостановка failed-события в pending для ручного ретрая (с изоляцией по workspaceId). */
export async function requeueOutboxEventForWorkspace(
  workspaceId: string,
  outboxId: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const row = await prisma.crmOutbox.findUnique({
    where: { id: outboxId },
    select: { id: true, workspaceId: true, status: true },
  });
  if (!row || row.workspaceId !== workspaceId) {
    return { ok: false, status: 404, error: "Событие очереди не найдено" };
  }
  await prisma.crmOutbox.update({
    where: { id: row.id },
    data: { status: "pending", attempts: 0, nextRetryAt: null, lastError: null },
  });
  return { ok: true };
}
