import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const VALID_SOURCES = new Set(["whatsapp", "instagram", "web", "meta_leadgen", "crm"]);
const VALID_STAGES = new Set(["new", "in_progress", "qualified", "won", "lost"]);

function cleanOptStr(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

/**
 * Ручное создание заявки в единой базе аналитики (для проектов без CRM).
 * Проксирует запрос в cool-traffic-mvp с проверкой CSRF, роли и workspaceId.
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
    typeof record.workspaceId === "string" ? record.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Недостаточно прав для создания заявки" },
      { status: 403 }
    );
  }

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "capi_analytics",
    { fallback: true }
  );
  if (!enabled) {
    return NextResponse.json(
      { error: "Продукт «Сквозная аналитика и Meta CAPI» отключён для этого workspace" },
      { status: 403 }
    );
  }

  const projectId = cleanOptStr(record.project_id ?? record.projectId, 100);
  if (!projectId) {
    return NextResponse.json({ error: "Укажите project_id" }, { status: 400 });
  }

  const source = cleanOptStr(record.source, 32) || "whatsapp";
  if (!VALID_SOURCES.has(source)) {
    return NextResponse.json(
      { error: "Некорректный source (whatsapp, instagram, web, meta_leadgen, crm)" },
      { status: 400 }
    );
  }

  const stage = cleanOptStr(record.stage, 32) || "new";
  if (!VALID_STAGES.has(stage)) {
    return NextResponse.json(
      { error: "Некорректный stage (new, in_progress, qualified, won, lost)" },
      { status: 400 }
    );
  }

  const rawValue = record.value;
  let value = 0;
  if (rawValue !== undefined && rawValue !== null && rawValue !== "") {
    const parsed = typeof rawValue === "number" ? rawValue : Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return NextResponse.json(
        { error: "Сумма заявки должна быть неотрицательным числом" },
        { status: 400 }
      );
    }
    value = parsed;
  }

  const wsQs = `?workspace_id=${encodeURIComponent(auth.actor.workspaceId)}`;
  const res = await callCoolTrafficApi(`/analytics/leads${wsQs}`, {
    method: "POST",
    body: {
      project_id: projectId,
      name: cleanOptStr(record.name, 200),
      phone: cleanOptStr(record.phone, 40),
      source,
      region: cleanOptStr(record.region, 120),
      ad_id: cleanOptStr(record.ad_id ?? record.adId, 100),
      ad_name: cleanOptStr(record.ad_name ?? record.adName, 200),
      campaign_id: cleanOptStr(record.campaign_id ?? record.campaignId, 100),
      ctwa_clid: cleanOptStr(record.ctwa_clid ?? record.ctwaClid, 255),
      stage,
      value,
      currency: "KZT",
    },
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json(res.data);
}
