import type { PipelineStage } from "@prisma/client";
import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { flushCrmOutbox } from "@/lib/crm-integrations";
import {
  deleteDealForActor,
  getDealDetailForActor,
  updateDealForActor,
} from "@/lib/crm-service";
import { isValidDealAmount } from "@/lib/deal-amount";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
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

  const { id } = await context.params;
  const res = await getDealDetailForActor(auth.actor, id);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json({ deal: res.deal });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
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

  if (record.amount !== undefined && !isValidDealAmount(record.amount)) {
    return NextResponse.json({ error: "Сумма должна быть числом не меньше нуля" }, { status: 400 });
  }

  const { id } = await context.params;
  const res = await updateDealForActor(auth.actor, id, {
    stage: typeof record.stage === "string" ? (record.stage as PipelineStage) : undefined,
    stageNote: typeof record.stageNote === "string" ? record.stageNote : undefined,
    title: typeof record.title === "string" ? record.title : undefined,
    amount: isValidDealAmount(record.amount) ? record.amount : undefined,
    assignedToId:
      typeof record.assignedToId === "string"
        ? record.assignedToId
        : record.assignedToId === null
          ? null
          : undefined,
    tags: Array.isArray(record.tags)
      ? record.tags.filter((t): t is string => typeof t === "string")
      : undefined,
    notes:
      typeof record.notes === "string"
        ? record.notes
        : record.notes === null
          ? null
          : undefined,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  await flushCrmOutbox();
  return NextResponse.json({ ok: true, deal: res.deal });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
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

  const { id } = await context.params;
  const res = await deleteDealForActor(auth.actor, id);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  await flushCrmOutbox();
  return NextResponse.json({ ok: true });
}
