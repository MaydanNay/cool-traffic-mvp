import type { PipelineStage } from "@prisma/client";
import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  createDealForActor,
  listDealsForActor,
  PIPELINE_STAGES,
} from "@/lib/crm-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const crmEnabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "crm_core",
    { fallback: true }
  );
  if (!crmEnabled) {
    return NextResponse.json(
      { error: "Модуль CRM (crm_core) отключён для этого workspace" },
      { status: 403 }
    );
  }

  const stageRaw = url.searchParams.get("stage")?.trim() as PipelineStage | undefined;
  const deals = await listDealsForActor(auth.actor, {
    stage: stageRaw && PIPELINE_STAGES.includes(stageRaw) ? stageRaw : undefined,
    source: url.searchParams.get("source") || undefined,
    assignedToId: url.searchParams.get("assignedToId") || undefined,
    adId: url.searchParams.get("adId") || undefined,
    campaignId: url.searchParams.get("campaignId") || undefined,
    dateFrom: url.searchParams.get("dateFrom") || undefined,
    dateTo: url.searchParams.get("dateTo") || undefined,
    q: url.searchParams.get("q") || undefined,
  });

  return NextResponse.json({
    workspaceId: auth.actor.workspaceId,
    role: auth.actor.role,
    deals,
  });
}

export async function POST(request: Request) {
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

  const crmEnabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "crm_core",
    { fallback: true }
  );
  if (!crmEnabled) {
    return NextResponse.json(
      { error: "Модуль CRM (crm_core) отключён для этого workspace" },
      { status: 403 }
    );
  }

  const title = typeof record.title === "string" ? record.title.trim() : "";
  if (!title) {
    return NextResponse.json({ error: "Поле title обязательно" }, { status: 400 });
  }

  const res = await createDealForActor(auth.actor, {
    title,
    leadId: typeof record.leadId === "string" ? record.leadId : undefined,
    leadName: typeof record.leadName === "string" ? record.leadName : undefined,
    phone: typeof record.phone === "string" ? record.phone : undefined,
    amount: typeof record.amount === "number" ? record.amount : undefined,
    currency: typeof record.currency === "string" ? record.currency : undefined,
    source: typeof record.source === "string" ? record.source : undefined,
    adId: typeof record.adId === "string" ? record.adId : undefined,
    assignedToId:
      typeof record.assignedToId === "string"
        ? record.assignedToId
        : record.assignedToId === null
          ? null
          : undefined,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json({ ok: true, deal: res.deal }, { status: 201 });
}
