import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi, getCoolTrafficServiceUrl } from "@/lib/cool-traffic-proxy";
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

  const projectId = (url.searchParams.get("project_id") || "").trim();
  const dateFrom = (url.searchParams.get("date_from") || "").trim();
  const dateTo = (url.searchParams.get("date_to") || "").trim();
  const stage = (url.searchParams.get("stage") || "").trim();
  const capiStatus = (url.searchParams.get("capi_status") || "").trim();
  const capiLogStatus = (url.searchParams.get("capi_log_status") || "").trim();
  const q = (url.searchParams.get("q") || "").trim();

  const common = new URLSearchParams();
  common.set("workspace_id", auth.actor.workspaceId);
  if (projectId) common.set("project_id", projectId);
  if (dateFrom) common.set("date_from", dateFrom);
  if (dateTo) common.set("date_to", dateTo);

  const leadsOffset = (url.searchParams.get("leads_offset") || "").trim();
  const leadsLimit = (url.searchParams.get("leads_limit") || "").trim();

  const leadsParams = new URLSearchParams(common);
  if (stage) leadsParams.set("stage", stage);
  if (capiStatus) leadsParams.set("capi_status", capiStatus);
  if (q) leadsParams.set("q", q);
  if (/^\d+$/.test(leadsOffset)) leadsParams.set("offset", leadsOffset);
  if (/^\d+$/.test(leadsLimit)) leadsParams.set("limit", leadsLimit);

  const capiParams = new URLSearchParams(common);
  if (capiLogStatus) capiParams.set("status", capiLogStatus);

  const wsQs = `?workspace_id=${encodeURIComponent(auth.actor.workspaceId)}`;
  const commonQs = `?${common.toString()}`;
  const leadsQs = `?${leadsParams.toString()}`;
  const capiQs = `?${capiParams.toString()}`;

  const [health, projects, dashboard, creatives, leads, capi] = await Promise.all([
    callCoolTrafficApi("/health"),
    callCoolTrafficApi(`/projects${wsQs}`),
    callCoolTrafficApi(`/analytics/dashboard${commonQs}`),
    callCoolTrafficApi(`/analytics/creatives${commonQs}`),
    callCoolTrafficApi(`/analytics/leads${leadsQs}`),
    callCoolTrafficApi(`/analytics/capi${capiQs}`),
  ]);

  const reachable = health.ok;
  const apiError =
    reachable && !dashboard.ok
      ? `Ошибка API cool-traffic-mvp (/analytics/dashboard): ${dashboard.error}`
      : null;

  return NextResponse.json({
    reachable,
    serviceUrl: getCoolTrafficServiceUrl(),
    health: health.ok ? health.data : null,
    healthError: health.ok ? null : health.error,
    apiError,
    projects: projects.ok ? projects.data : [],
    dashboard: dashboard.ok ? dashboard.data : null,
    creatives: creatives.ok ? creatives.data : null,
    leads: leads.ok ? leads.data : null,
    capi: capi.ok ? capi.data : null,
  });
}
