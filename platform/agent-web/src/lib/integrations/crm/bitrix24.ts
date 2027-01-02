import { parseCtwaClid } from "@/lib/integrations/crm/ctwa";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_WORKSPACE_ID,
  getWorkspaceModuleConfig,
  isWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

export const BITRIX_READONLY_ERROR =
  "Диалог из Битрикс24 — только просмотр. Отвечайте клиенту в Битрикс24";

export function isBitrixReadonlyConversation(
  row: {
    channel?: string | null;
    readOnly?: boolean | null;
  } | null
): boolean {
  if (!row) return false;
  return row.readOnly === true || row.channel === "bitrix24";
}

export async function isBitrixEnabled(
  workspaceId = DEFAULT_WORKSPACE_ID
): Promise<boolean> {
  if ((process.env.BITRIX24_ENABLED || "").trim().toLowerCase() === "true") {
    return true;
  }
  return isWorkspaceModuleEnabled(workspaceId, "bitrix24_sync", {
    fallback: false,
  });
}

export async function getBitrixPortalConfig(workspaceId = DEFAULT_WORKSPACE_ID): Promise<{
  portalUrl: string | null;
  webhookUrl: string;
  timezone: string;
}> {
  const cfg = await getWorkspaceModuleConfig(workspaceId, "bitrix24_sync").catch(() => null);
  const webhookRef =
    typeof cfg?.webhookUrlRef === "string" && /^[A-Z0-9_]+$/.test(cfg.webhookUrlRef.trim())
      ? cfg.webhookUrlRef.trim()
      : "BITRIX24_WEBHOOK_URL";

  const webhookUrl =
    (process.env[webhookRef] || "").trim() ||
    (process.env.BITRIX24_WEBHOOK_URL || "").trim();

  let portalUrl: string | null =
    typeof cfg?.portalUrl === "string" && cfg.portalUrl.trim()
      ? cfg.portalUrl.trim()
      : (process.env.BITRIX24_PORTAL_URL || "").trim() || null;

  if (!portalUrl && webhookUrl) {
    try {
      portalUrl = new URL(webhookUrl).origin;
    } catch {
      portalUrl = null;
    }
  }

  const timezone =
    (typeof cfg?.timezone === "string" && cfg.timezone.trim()) ||
    process.env.BITRIX24_TIMEZONE ||
    process.env.AMO_TIMEZONE ||
    "Asia/Almaty";

  return { portalUrl, webhookUrl, timezone };
}

export async function callBitrixRest<T = unknown>(
  webhookUrl: string,
  method: string,
  params: Record<string, unknown> = {}
): Promise<
  | { ok: true; result: T; total?: number }
  | { ok: false; status: number; error: string }
> {
  const base = webhookUrl.trim().replace(/\/+$/, "");
  if (!base) {
    return { ok: false, status: 0, error: "BITRIX24_WEBHOOK_URL не настроен" };
  }

  try {
    const res = await fetch(`${base}/${method}.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10_000),
    });

    const data = (await res.json().catch(() => null)) as {
      result?: T;
      total?: number;
      error?: string;
      error_description?: string;
    } | null;

    if (!res.ok || data?.error) {
      const rawErr =
        data?.error_description || data?.error || `Bitrix24 HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        error: rawErr.split(base).join("[redacted]"),
      };
    }

    return {
      ok: true,
      result: (data?.result ?? ({} as T)) as T,
      total: typeof data?.total === "number" ? data.total : undefined,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Ошибка запроса к Битрикс24";
    return {
      ok: false,
      status: 0,
      error: rawMsg.split(base).join("[redacted]"),
    };
  }
}

/** Повтор при лимите запросов и обрыве связи (статус 0): Битрикс24 не присылает событие второй раз. */
async function readBitrix<T>(webhookUrl: string, method: string, id: string) {
  let res = await callBitrixRest<T>(webhookUrl, method, { id });
  for (let attempt = 1; attempt <= 4 && !res.ok && (res.status === 0 || res.status === 429 || res.status >= 500); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** (attempt - 1)));
    res = await callBitrixRest<T>(webhookUrl, method, { id });
  }
  return res;
}

const BITRIX_STAGE_FRESH_MS = 7 * 24 * 60 * 60_000;

function extractBitrixCtwaClid(
  record: Record<string, unknown>,
  preferredKey?: string | null
): string | undefined {
  if (preferredKey) {
    const preferred = parseCtwaClid(record[preferredKey]);
    if (preferred) return preferred;
  }
  for (const [key, value] of Object.entries(record)) {
    if (!key.toUpperCase().startsWith("UF_CRM_") || !key.toUpperCase().includes("CTWA")) {
      continue;
    }
    const found = parseCtwaClid(value);
    if (found) return found;
  }
  return undefined;
}

/** Читает стадию, сумму, телефон и ctwa_clid сделки с портала. null: доступ к порталу не настроен или не ответил. */
export async function fetchBitrixDeal(
  workspaceId: string,
  dealId: string
): Promise<{
  stageId: string;
  amount?: number;
  phone?: string;
  ctwaClid?: string;
  modifiedAt?: number;
  /** false: стадия не менялась больше недели, то есть это правка старой сделки. */
  stageMovedRecently: boolean;
} | null> {
  // Битрикс24 не присылает событие второй раз, поэтому сбой базы при чтении настроек пережидаем
  let moduleCfg: Record<string, unknown> | null = null;
  for (let attempt = 1; ; attempt += 1) {
    try {
      moduleCfg = (await getWorkspaceModuleConfig(workspaceId, "bitrix24_sync", {
        throwOnError: true,
      })) as Record<string, unknown> | null;
      break;
    } catch (error) {
      if (attempt === 4) {
        console.error("[bitrix24] не удалось прочитать настройки, сделку не читаем", { workspaceId, dealId, error });
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
    }
  }
  const { webhookUrl } = await getBitrixPortalConfig(workspaceId);
  if (!webhookUrl) return null;
  // Общий портал только у основного workspace: под тем же номером там сделка другого клиента
  if (workspaceId !== DEFAULT_WORKSPACE_ID && webhookUrl === (process.env.BITRIX24_WEBHOOK_URL || "").trim()) {
    console.error("[bitrix24] у workspace нет своего webhookUrlRef, сделку не читаем", { workspaceId, dealId });
    return null;
  }
  const ctwaFieldKey =
    typeof moduleCfg?.ctwaFieldKey === "string" && moduleCfg.ctwaFieldKey.trim()
      ? moduleCfg.ctwaFieldKey.trim()
      : null;

  const res = await readBitrix<Record<string, unknown>>(webhookUrl, "crm.deal.get", dealId);
  if (!res.ok || !res.result.STAGE_ID) {
    console.error("[bitrix24] не удалось прочитать сделку", { dealId, error: res.ok ? "нет стадии" : res.error });
    return null;
  }
  const deal = res.result;
  const seconds = (raw: unknown) => Math.floor(Date.parse(String(raw ?? "")) / 1000) || undefined;

  // Отчёт ведётся в тенге: сумму в другой валюте не выдаём за тенге
  const currency = String(deal.CURRENCY_ID || "KZT").toUpperCase();
  if (currency !== "KZT") {
    console.warn("[bitrix24] сумма сделки не в тенге, в рекламу уйдёт 0", { dealId, currency });
  }

  let ctwaClid = extractBitrixCtwaClid(deal, ctwaFieldKey);
  let phone: string | undefined;
  const rawContactId =
    Number(deal.CONTACT_ID) > 0
      ? String(deal.CONTACT_ID)
      : Array.isArray(deal.CONTACT_IDS) && deal.CONTACT_IDS.length > 0 && Number(deal.CONTACT_IDS[0]) > 0
        ? String(deal.CONTACT_IDS[0])
        : "";
  if (rawContactId) {
    const contact = await readBitrix<Record<string, unknown>>(
      webhookUrl,
      "crm.contact.get",
      rawContactId
    );
    if (contact.ok && contact.result) {
      const phones = Array.isArray(contact.result.PHONE)
        ? (contact.result.PHONE as Array<{ VALUE?: string }>)
        : [];
      phone = phones.map((item) => item?.VALUE?.trim()).find(Boolean) || undefined;
      if (!ctwaClid) {
        ctwaClid = extractBitrixCtwaClid(contact.result, ctwaFieldKey);
      }
    }
  }

  const movedAt = seconds(deal.MOVED_TIME);
  return {
    stageId: String(deal.STAGE_ID),
    amount: currency === "KZT" ? Number(deal.OPPORTUNITY) || 0 : 0,
    phone,
    ctwaClid,
    modifiedAt: seconds(deal.DATE_MODIFY),
    stageMovedRecently: !movedAt || Date.now() - movedAt * 1000 < BITRIX_STAGE_FRESH_MS,
  };
}

export async function setBitrixSyncState(
  key: string,
  value: Record<string, unknown>
) {
  await prisma.bitrixSyncState.upsert({
    where: { key },
    create: { key, value: value as never },
    update: { value: value as never },
  });
}

export async function getBitrixSyncState(
  key: string
): Promise<Record<string, unknown> | null> {
  const row = await prisma.bitrixSyncState.findUnique({ where: { key } });
  if (!row || !row.value || typeof row.value !== "object" || Array.isArray(row.value)) {
    return null;
  }
  return row.value as Record<string, unknown>;
}

/**
 * Выполняет сверку с Битрикс24: если задан входящий REST webhook — подтягивает
 * сотрудников (user.get) и проверяет доступность сделок (crm.deal.list),
 * иначе фиксирует запрос сверки в BitrixSyncState.
 */
export async function reconcileBitrix24(workspaceId = DEFAULT_WORKSPACE_ID): Promise<{
  ok: boolean;
  usersSynced: number;
  dealsCount: number | null;
  error?: string;
}> {
  const nowIso = new Date().toISOString();
  await setBitrixSyncState("reconcile_requested", { requestedAt: nowIso });

  const { webhookUrl } = await getBitrixPortalConfig(workspaceId);
  if (!webhookUrl) {
    return { ok: true, usersSynced: 0, dealsCount: null };
  }

  const usersRes = await callBitrixRest<
    Array<{
      ID?: string | number;
      NAME?: string;
      LAST_NAME?: string;
      EMAIL?: string;
      ACTIVE?: boolean;
    }>
  >(webhookUrl, "user.get", { ACTIVE: true });

  if (!usersRes.ok) {
    await setBitrixSyncState("token_status", {
      status: "error",
      error: usersRes.error,
      checkedAt: nowIso,
    });
    return { ok: false, usersSynced: 0, dealsCount: null, error: usersRes.error };
  }

  const users = Array.isArray(usersRes.result) ? usersRes.result : [];
  let usersSynced = 0;
  for (const u of users) {
    const bitrixUserId = u.ID !== undefined ? String(u.ID) : "";
    if (!bitrixUserId) continue;
    const fullName = [u.NAME, u.LAST_NAME].filter(Boolean).join(" ").trim() || `User ${bitrixUserId}`;
    await prisma.bitrixUser.upsert({
      where: { bitrixUserId },
      create: {
        bitrixUserId,
        name: fullName.slice(0, 120),
        email: typeof u.EMAIL === "string" ? u.EMAIL.trim().toLowerCase() : null,
        isExcluded: false,
      },
      update: {
        name: fullName.slice(0, 120),
        email: typeof u.EMAIL === "string" ? u.EMAIL.trim().toLowerCase() : null,
      },
    });
    usersSynced += 1;
  }

  const dealsRes = await callBitrixRest<Array<{ ID?: string | number }>>(
    webhookUrl,
    "crm.deal.list",
    { select: ["ID", "TITLE", "STAGE_ID"] }
  );
  const dealsCount = dealsRes.ok
    ? typeof dealsRes.total === "number"
      ? dealsRes.total
      : Array.isArray(dealsRes.result)
        ? dealsRes.result.length
        : null
    : null;

  await Promise.all([
    setBitrixSyncState("token_status", { status: "ok", checkedAt: nowIso }),
    setBitrixSyncState("last_reconcile", {
      at: nowIso,
      usersSynced,
      dealsCount,
    }),
  ]);

  return { ok: true, usersSynced, dealsCount };
}
