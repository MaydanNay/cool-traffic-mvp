import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";

const ALLOWED_CRM_TYPES = new Set(["none", "altegio", "amocrm"]);

function optString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, maxLen);
  return trimmed || undefined;
}

function optPositiveNumber(value: unknown): number | undefined {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const auth = await authorizeCrmFromRequest(
    request,
    typeof body.workspaceId === "string" ? body.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role === "viewer") {
    return NextResponse.json({ error: "Роль viewer не может запускать онбординг" }, { status: 403 });
  }

  const clientName = optString(body.client_name, 200);
  if (!clientName) {
    return NextResponse.json({ error: "Укажите название клиента" }, { status: 400 });
  }

  const crmRaw = typeof body.crm_type === "string" ? body.crm_type.trim().toLowerCase() : "none";
  const payload: Record<string, unknown> = {
    client_name: clientName,
    crm_type: ALLOWED_CRM_TYPES.has(crmRaw) ? crmRaw : "none",
  };
  const briefId = optString(body.brief_id, 100);
  const projectId = optString(body.project_id, 100);
  const niche = optString(body.niche, 120);
  const metaAccountId = optString(body.meta_ad_account_id, 64);
  const contactEmail = optString(body.contact_email, 200);
  const contactPhone = optString(body.contact_phone, 64);
  const budgetMonthly = optPositiveNumber(body.budget_monthly);
  const targetCpl = optPositiveNumber(body.target_cpl);

  if (briefId) payload.brief_id = briefId;
  if (projectId) payload.project_id = projectId;
  if (niche) payload.niche = niche;
  if (metaAccountId) payload.meta_ad_account_id = metaAccountId;
  if (contactEmail) payload.contact_email = contactEmail;
  if (contactPhone) payload.contact_phone = contactPhone;
  if (budgetMonthly !== undefined) payload.budget_monthly = budgetMonthly;
  if (targetCpl !== undefined) payload.target_cpl = targetCpl;

  const res = await callCoolTrafficApi("/onboarding/brief", {
    method: "POST",
    body: payload,
    timeoutMs: 60_000,
  });

  if (!res.ok) {
    return NextResponse.json(
      { error: res.error, details: res.data ?? null },
      { status: res.status }
    );
  }
  return NextResponse.json(res.data);
}
