import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { exportSalesAuditCsvForActor } from "@/lib/sales-audit-service";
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

  const enabled = await isWorkspaceModuleEnabled(
    auth.actor.workspaceId,
    "sales_ai_audit",
    { fallback: false }
  );
  if (!enabled) {
    return NextResponse.json(
      { error: "Модуль ИИ-аудита (sales_ai_audit) отключён для этого workspace" },
      { status: 403 }
    );
  }

  const { id } = await context.params;
  const res = await exportSalesAuditCsvForActor(auth.actor, id);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return new NextResponse(res.csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="sales-audit-${id}.csv"`,
    },
  });
}
