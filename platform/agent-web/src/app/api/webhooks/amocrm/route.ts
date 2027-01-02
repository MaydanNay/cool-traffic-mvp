import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { flushCrmOutbox } from "@/lib/crm-integrations";
import {
  isFinalLostStatus,
  isFinalWonStatus,
  parseAmount,
  parseStage,
  recordExternalDeal,
  withExternalDealLock,
} from "@/lib/integrations/crm/external-sales";
import {
  DEFAULT_WORKSPACE_ID,
  getWorkspaceModuleConfig,
} from "@/lib/workspace-modules";

function safeEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function asStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => String(x).trim()).filter(Boolean);
}

type AmoLead = {
  leadId: string;
  statusId: string;
  pipelineId: string;
  previousStatusId?: string;
  previousPipelineId?: string;
  explicitStage: string;
  price?: number;
  phone: string;
  modifiedAt?: number;
  statusChanged: boolean;
};

/**
 * Стандартный вебхук amoCRM: leads[status][N] — смена этапа, leads[update][N] — правка полей.
 * В одном запросе может быть несколько сделок. Созданные (leads[add]) не берём:
 * импорт старой базы превратился бы в новые продажи.
 */
function parseAmoForm(form: FormData): AmoLead[] {
  const get = (key: string) => String(form.get(key) ?? "").trim();
  const items: AmoLead[] = [];
  for (const kind of ["status", "update"] as const) {
    for (let i = 0; form.has(`leads[${kind}][${i}][id]`); i += 1) {
      const field = (name: string) => get(`leads[${kind}][${i}][${name}]`);
      items.push({
        leadId: field("id"),
        statusId: field("status_id"),
        pipelineId: field("pipeline_id"),
        previousStatusId: field("old_status_id") || undefined,
        previousPipelineId: field("old_pipeline_id") || undefined,
        explicitStage: get("stage"),
        price: parseAmount(field("price")),
        phone: get("phone"),
        modifiedAt: Number(field("last_modified") || field("updated_at")) || undefined,
        statusChanged: kind === "status",
      });
    }
  }
  if (items.length === 0 && get("lead_id")) {
    items.push({
      leadId: get("lead_id"),
      statusId: get("status_id"),
      pipelineId: get("pipeline_id"),
      explicitStage: get("stage"),
      price: parseAmount(get("price")),
      phone: get("phone"),
      statusChanged: true,
    });
  }
  return items;
}

/**
 * Приём вебхуков смены статуса и суммы сделки из amoCRM для передачи и отмены конверсий в Meta CAPI.
 * Защита fail-closed по AMOCRM_WEBHOOK_SECRET (X-Amo-Webhook-Secret или ?secret=).
 */
export async function POST(request: Request) {
  const expected = (process.env.AMOCRM_WEBHOOK_SECRET || "").trim();
  if (!expected) {
    return NextResponse.json(
      { error: "AMOCRM_WEBHOOK_SECRET не настроен" },
      { status: 503 }
    );
  }

  const url = new URL(request.url);
  const provided =
    request.headers.get("x-amo-webhook-secret")?.trim() ||
    url.searchParams.get("secret")?.trim() ||
    "";

  if (!provided || !safeEqual(provided, expected)) {
    return NextResponse.json(
      { error: "Неверный секрет вебхука amoCRM" },
      { status: 401 }
    );
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let workspaceId =
    url.searchParams.get("workspaceId")?.trim() || DEFAULT_WORKSPACE_ID;
  const items: AmoLead[] = [];

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = await request.formData().catch(() => null);
    if (form) items.push(...parseAmoForm(form));
  } else {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body && typeof body === "object") {
      if (typeof body.workspaceId === "string" && body.workspaceId.trim()) {
        workspaceId = body.workspaceId.trim();
      }
      items.push({
        leadId: String(body.lead_id ?? body.id ?? "").trim(),
        statusId: String(body.status_id ?? "").trim(),
        pipelineId: String(body.pipeline_id ?? "").trim(),
        explicitStage: typeof body.stage === "string" ? body.stage.trim() : "",
        price: parseAmount(body.price ?? body.value),
        phone: typeof body.phone === "string" ? body.phone.trim() : "",
        statusChanged: true,
      });
    }
  }

  const cfg = await getWorkspaceModuleConfig(workspaceId, "amocrm_sync");
  const qualifiedIds = asStringArray(cfg?.qualifiedStatusIds);
  const wonIds = asStringArray(cfg?.wonStatusIds);
  // Этапы, переход на которые отменяет продажу. Нужны, если «Успешно» — собственный этап, а не 142
  const cancelIds = asStringArray(cfg?.cancelStatusIds);

  const results = [];
  for (const item of items) {
    if (!item.leadId) continue;
    const { statusId } = item;
    let stage = parseStage(item.explicitStage);
    if (!stage && statusId) {
      if (wonIds.includes(statusId)) stage = "won";
      else if (qualifiedIds.includes(statusId)) stage = "qualified";
      else if (cancelIds.includes(statusId)) stage = "in_progress";
      else if (isFinalWonStatus(statusId)) stage = "won";
      else if (isFinalLostStatus(statusId)) stage = "lost";
    }
    results.push(
      await withExternalDealLock(workspaceId, "amocrm", item.leadId, () =>
        recordExternalDeal({
          workspaceId,
          system: "amocrm",
          dealId: item.leadId,
          stage,
          statusId: statusId || undefined,
          pipelineId: item.pipelineId || undefined,
          previousStatusId: item.previousStatusId,
          previousPipelineId: item.previousPipelineId,
          hasCustomWon: wonIds.length > 0,
          value: item.price,
          phone: item.phone || undefined,
          modifiedAt: item.modifiedAt,
          statusChanged: item.statusChanged,
        })
      )
    );
  }

  const result = results.find((r) => r.queued) ?? results.find((r) => r.stage);
  if (!result) {
    return NextResponse.json({
      ok: true,
      queued: false,
      reason: "stage_not_mapped_or_missing_lead_id",
    });
  }
  if (result.queued) {
    // Не ждём отправку: amoCRM считает вебхук недоставленным, если ответ идёт дольше 2 секунд
    void flushCrmOutbox();
  }

  return NextResponse.json({ ok: true, ...result });
}
