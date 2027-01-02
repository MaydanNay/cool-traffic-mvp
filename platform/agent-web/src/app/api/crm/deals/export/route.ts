import type { PipelineStage } from "@prisma/client";
import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { exportDealsCsvForActor, PIPELINE_STAGES } from "@/lib/crm-service";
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
  const csv = await exportDealsCsvForActor(auth.actor, {
    stage: stageRaw && PIPELINE_STAGES.includes(stageRaw) ? stageRaw : undefined,
    source: url.searchParams.get("source") || undefined,
    assignedToId: url.searchParams.get("assignedToId") || undefined,
    adId: url.searchParams.get("adId") || undefined,
    campaignId: url.searchParams.get("campaignId") || undefined,
    dateFrom: url.searchParams.get("dateFrom") || undefined,
    dateTo: url.searchParams.get("dateTo") || undefined,
    q: url.searchParams.get("q") || undefined,
  });

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="crm-deals-${auth.actor.workspaceId}.csv"`,
    },
  });
}
