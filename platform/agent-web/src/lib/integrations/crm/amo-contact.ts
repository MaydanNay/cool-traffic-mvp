import { parseCtwaClid } from "@/lib/integrations/crm/ctwa";
import { DEFAULT_WORKSPACE_ID, getWorkspaceModuleConfig } from "@/lib/workspace-modules";

export type AmoPhoneResult =
  /** phone/ctwaClid пустые: доступ к amoCRM не настроен, сделка удалена или у контакта нет данных. */
  { ok: true; phone?: string; ctwaClid?: string; noAccess?: boolean } | { ok: false; error: string };

type AmoCustomField = {
  field_id?: number | string;
  field_name?: string;
  field_code?: string;
  values?: Array<{ value?: unknown }>;
};
type AmoLead = {
  custom_fields_values?: AmoCustomField[] | null;
  _embedded?: { contacts?: Array<{ id?: number; is_main?: boolean }> };
};
type AmoContact = {
  custom_fields_values?: AmoCustomField[] | null;
};

function extractAmoCtwaClid(
  fields: AmoCustomField[] | null | undefined,
  cfg?: Record<string, unknown> | null
): string | undefined {
  if (!Array.isArray(fields)) return undefined;
  const targetId =
    cfg?.ctwaFieldId !== undefined && cfg?.ctwaFieldId !== null && String(cfg.ctwaFieldId).trim()
      ? String(cfg.ctwaFieldId).trim()
      : "";
  const targetCode =
    typeof cfg?.ctwaFieldCode === "string" ? cfg.ctwaFieldCode.trim().toUpperCase() : "";

  for (const field of fields) {
    if (!field || typeof field !== "object") continue;
    const fId = field.field_id !== undefined ? String(field.field_id).trim() : "";
    const fCode = typeof field.field_code === "string" ? field.field_code.trim().toUpperCase() : "";
    const fName = typeof field.field_name === "string" ? field.field_name.trim().toLowerCase() : "";
    const matched =
      (targetId && fId === targetId) ||
      (targetCode && fCode === targetCode) ||
      (!targetId && !targetCode && (fCode.toLowerCase().includes("ctwa") || fName.includes("ctwa")));
    if (!matched) continue;
    const clid = parseCtwaClid(field.values?.[0]?.value);
    if (clid) return clid;
  }
  return undefined;
}

/**
 * Доступ к аккаунту amoCRM. Общие AMO_BASE_URL и AMO_LONG_LIVED_TOKEN только у основного workspace:
 * номера сделок в разных аккаунтах совпадают, и чужой аккаунт отдал бы телефон чужого клиента.
 * Остальным нужны свои baseUrl и tokenRef (имя переменной окружения) в настройках amocrm_sync.
 */
async function getAmoAccess(
  workspaceId: string
): Promise<{ baseUrl: string; token: string; cfg: Record<string, unknown> | null } | null> {
  const cfg = await getWorkspaceModuleConfig(workspaceId, "amocrm_sync", { throwOnError: true });
  const ownUrl = typeof cfg?.baseUrl === "string" ? cfg.baseUrl.trim() : "";
  const ownRef = typeof cfg?.tokenRef === "string" ? cfg.tokenRef.trim() : "";
  let baseUrl = "";
  let token = "";
  if (ownUrl || ownRef) {
    // Настройка с ошибкой не то же, что её отсутствие: продажа подождёт исправления, причина видна в очереди.
    // Токен уходит только в amoCRM и только из переменных, предназначенных для него
    const urlOk = /^https:\/\/[a-z0-9-]+\.(amocrm\.(ru|com)|kommo\.com)\/?$/i.test(ownUrl);
    const refOk = /^AMO(CRM)?_[A-Z0-9_]*TOKEN[A-Z0-9_]*$/.test(ownRef);
    if (!urlOk || !refOk) throw new Error("проверьте baseUrl и tokenRef в настройках amocrm_sync");
    baseUrl = ownUrl;
    token = (process.env[ownRef] || "").trim();
    if (!token) throw new Error(`переменная ${ownRef} не передана в agent-web`);
  } else if (workspaceId === DEFAULT_WORKSPACE_ID) {
    baseUrl = (process.env.AMO_BASE_URL || "").trim();
    token = (process.env.AMO_LONG_LIVED_TOKEN || "").trim();
  }
  return baseUrl && token
    ? { baseUrl: baseUrl.replace(/\/+$/, ""), token, cfg: (cfg as Record<string, unknown> | null) ?? null }
    : null;
}

/** Телефон и ctwa_clid основного контакта/сделки amoCRM. ok: false — временный сбой, запрос нужно повторить. */
export async function fetchAmoDealPhone(workspaceId: string, dealId: string): Promise<AmoPhoneResult> {
  if (!/^\d+$/.test(dealId)) return { ok: true };
  const read = async <T>(access: { baseUrl: string; token: string }, path: string): Promise<T | null> => {
    const res = await fetch(`${access.baseUrl}/api/v4/${path}`, {
      headers: { Authorization: `Bearer ${access.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    if (res.status === 204 || res.status === 404) {
      await res.body?.cancel().catch(() => {});
      return null; // сделки или контакта больше нет
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(res.status === 401 ? "HTTP 401, проверьте токен" : `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  };

  try {
    const access = await getAmoAccess(workspaceId);
    if (!access) return { ok: true, noAccess: true };
    const lead = await read<AmoLead>(access, `leads/${dealId}?with=contacts`);
    let ctwaClid = extractAmoCtwaClid(lead?.custom_fields_values, access.cfg);
    const contacts = lead?._embedded?.contacts ?? [];
    const contactId = (contacts.find((c) => c.is_main) ?? contacts[0])?.id;
    if (!contactId) return { ok: true, ...(ctwaClid ? { ctwaClid } : {}) };
    const contact = await read<AmoContact>(access, `contacts/${contactId}`);
    if (!ctwaClid) {
      ctwaClid = extractAmoCtwaClid(contact?.custom_fields_values, access.cfg);
    }
    const values = contact?.custom_fields_values?.find((f) => f.field_code === "PHONE")?.values ?? [];
    for (const { value } of values) {
      const digits = String(value ?? "").replace(/\D/g, "");
      if (digits.length >= 10) {
        return {
          ok: true,
          phone: digits.length === 11 && digits.startsWith("8") ? `7${digits.slice(1)}` : digits,
          ...(ctwaClid ? { ctwaClid } : {}),
        };
      }
    }
    return { ok: true, ...(ctwaClid ? { ctwaClid } : {}) };
  } catch (error) {
    return { ok: false, error: `amoCRM: ${error instanceof Error ? error.message : String(error)}` };
  }
}
