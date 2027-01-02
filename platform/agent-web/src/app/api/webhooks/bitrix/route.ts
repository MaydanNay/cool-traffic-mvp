import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { fetchBitrixDeal, isBitrixEnabled, setBitrixSyncState } from "@/lib/bitrix24";
import { flushCrmOutbox } from "@/lib/crm-integrations";
import { parseCtwaClid } from "@/lib/integrations/crm/ctwa";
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

/**
 * Приём исходящих вебхуков Битрикс24 (ONCRMDEALADD, ONCRMLEADADD, ONIMBOTMESSAGEADD и др.).
 * Защита fail-closed по BITRIX24_WEBHOOK_SECRET (header X-Bitrix-Webhook-Secret или auth[application_token]).
 */
export async function POST(request: Request) {
  const expected = (process.env.BITRIX24_WEBHOOK_SECRET || "").trim();
  if (!expected) {
    return NextResponse.json(
      { error: "BITRIX24_WEBHOOK_SECRET не настроен" },
      { status: 503 }
    );
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  const url = new URL(request.url);
  const workspaceId =
    url.searchParams.get("workspaceId")?.trim() || DEFAULT_WORKSPACE_ID;
  let eventName = "";
  let applicationToken = "";
  let domain = "";
  let dealId = "";
  let stageId = "";
  let explicitStage = "";
  let amount: number | undefined;
  let phone: string | undefined;
  let ctwaClid: string | undefined;

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = await request.formData().catch(() => null);
    if (form) {
      eventName = String(form.get("event") || "").trim();
      applicationToken = String(form.get("auth[application_token]") || "").trim();
      domain = String(form.get("auth[domain]") || "").trim();
      dealId = String(form.get("data[FIELDS][ID]") || "").trim();
      stageId = String(form.get("data[FIELDS][STAGE_ID]") || "").trim();
      amount = parseAmount(form.get("data[FIELDS][OPPORTUNITY]"));
    }
  } else {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body && typeof body === "object") {
      eventName = typeof body.event === "string" ? body.event.trim() : "";
      const authObj =
        body.auth && typeof body.auth === "object" && !Array.isArray(body.auth)
          ? (body.auth as Record<string, unknown>)
          : null;
      applicationToken =
        typeof authObj?.application_token === "string"
          ? authObj.application_token.trim()
          : "";
      domain = typeof authObj?.domain === "string" ? authObj.domain.trim() : "";
      dealId = String(body.deal_id ?? body.ID ?? "").trim();
      stageId = String(body.STAGE_ID ?? body.stage_id ?? "").trim();
      explicitStage = typeof body.stage === "string" ? body.stage.trim() : "";
      amount = parseAmount(body.OPPORTUNITY ?? body.amount ?? body.value);
      if (typeof body.phone === "string" && body.phone.trim()) phone = body.phone.trim();
      ctwaClid = parseCtwaClid(body.ctwa_clid) ?? parseCtwaClid(body.ctwaClid);
    }
  }

  const headerSecret = request.headers.get("x-bitrix-webhook-secret")?.trim() || "";
  const provided = headerSecret || applicationToken;

  if (!provided || !safeEqual(provided, expected)) {
    return NextResponse.json({ error: "Неверный токен вебхука Битрикс24" }, { status: 401 });
  }

  const enabled = await isBitrixEnabled(workspaceId);
  if (!enabled) {
    return NextResponse.json({ ok: true, ignored: true, reason: "disabled" });
  }

  await setBitrixSyncState("last_webhook", {
    at: new Date().toISOString(),
    event: eventName || "unknown",
    domain: domain || null,
  });

  // Продажи, исправления суммы и отмены из сделок уходят в рекламную аналитику
  let capiQueued = false;
  const event = eventName.toUpperCase();
  if (dealId && (event === "ONCRMDEALUPDATE" || event === "ONCRMDEALADD" || explicitStage)) {
    const cfg = await getWorkspaceModuleConfig(workspaceId, "bitrix24_sync");
    const ids = (raw: unknown) => (Array.isArray(raw) ? raw.map((x) => String(x).trim()) : []);

    const res = await withExternalDealLock(workspaceId, "bitrix24", dealId, async () => {
      // Стандартное событие Битрикс24 содержит только номер сделки, остальное читаем с портала.
      // Читаем внутри очереди: последнее событие всегда увидит последнее состояние
      const deal = /^\d+$/.test(dealId) ? await fetchBitrixDeal(workspaceId, dealId) : null;
      const status = deal?.stageId || stageId;
      let stage = parseStage(explicitStage);
      if (!stage && status) {
        if (ids(cfg?.wonStageIds).includes(status)) stage = "won";
        else if (ids(cfg?.qualifiedStageIds).includes(status)) stage = "qualified";
        // Этапы, переход на которые отменяет продажу. Нужны, если «Успешно» — собственный этап, а не WON
        else if (ids(cfg?.cancelStageIds).includes(status)) stage = "in_progress";
        else if (isFinalWonStatus(status)) stage = "won";
        else if (isFinalLostStatus(status)) stage = "lost";
      }
      return recordExternalDeal({
        workspaceId,
        system: "bitrix24",
        dealId,
        stage,
        statusId: status || undefined,
        pipelineId: status ? (status.match(/^C(\d+):/i)?.[1] ?? "0") : undefined,
        hasCustomWon: ids(cfg?.wonStageIds).length > 0,
        value: deal?.amount ?? amount,
        phone: phone || deal?.phone,
        ctwaClid: ctwaClid || deal?.ctwaClid,
        modifiedAt: deal?.modifiedAt,
        statusChanged: deal?.stageMovedRecently ?? true,
      });
    });
    capiQueued = res.queued;
    if (res.queued) {
      await flushCrmOutbox();
    }
  }

  return NextResponse.json({ ok: true, event: eventName || "unknown", capiQueued });
}
