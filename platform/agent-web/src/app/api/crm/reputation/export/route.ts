import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { exportReputationCsvForActor } from "@/lib/reputation-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      {
        status: auth.status,
        headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      }
    );
  }

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return NextResponse.json(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      {
        status: 403,
        headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      }
    );
  }

  const res = await exportReputationCsvForActor(auth.actor);
  if (!res.ok) {
    return NextResponse.json(
      { error: res.error },
      {
        status: res.status,
        headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
      }
    );
  }

  return new NextResponse(res.csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="ai-reputation-report.csv"',
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
