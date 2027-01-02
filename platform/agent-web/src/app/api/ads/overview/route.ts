import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi, getCoolTrafficServiceUrl } from "@/lib/cool-traffic-proxy";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const projectId = (url.searchParams.get("project_id") || "").trim();
  const wsId = auth.actor.workspaceId;
  const qsProject = projectId ? `&project_id=${encodeURIComponent(projectId)}` : "";
  const qsWorkspace =
    wsId && wsId !== "default" ? `&workspace_id=${encodeURIComponent(wsId)}` : "";
  const qsProjects =
    wsId && wsId !== "default" ? `?workspace_id=${encodeURIComponent(wsId)}` : "";
  const qsAttr = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";

  const [health, projects, runs, playbooks, attribution, outbox, onboardingRuns] =
    await Promise.all([
      callCoolTrafficApi("/health"),
      callCoolTrafficApi(`/projects${qsProjects}`),
      callCoolTrafficApi("/runs?limit=30"),
      callCoolTrafficApi(`/playbooks?limit=50${qsProject}${qsWorkspace}`),
      callCoolTrafficApi(`/attribution/summary${qsAttr}`),
      callCoolTrafficApi("/outbox?limit=30"),
      callCoolTrafficApi("/onboarding/runs?limit=15"),
    ]);

  const reachable = health.ok;
  const authOrApiError =
    reachable && !projects.ok
      ? `Ошибка доступа к cool-traffic-mvp (/projects): ${projects.error}`
      : null;

  return NextResponse.json({
    reachable,
    serviceUrl: getCoolTrafficServiceUrl(),
    health: health.ok ? health.data : null,
    healthError: health.ok ? null : health.error,
    apiError: authOrApiError,
    projects: projects.ok ? projects.data : [],
    runs: runs.ok ? runs.data : [],
    playbooks: playbooks.ok ? playbooks.data : { count: 0, items: [] },
    attribution: attribution.ok ? attribution.data : null,
    outbox: outbox.ok ? outbox.data : [],
    onboardingRuns: onboardingRuns.ok ? onboardingRuns.data : [],
  });
}
