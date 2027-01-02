import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";

const ALLOWED_JOBS = new Set(["rnp", "alerts", "report", "capi-sync", "playbooks"]);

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
    return NextResponse.json({ error: "Роль viewer не может запускать задачи" }, { status: 403 });
  }

  const job = typeof body.job === "string" ? body.job.trim() : "";
  if (!ALLOWED_JOBS.has(job)) {
    return NextResponse.json({ error: "Недопустимая задача" }, { status: 400 });
  }

  const params = new URLSearchParams();
  if (job === "capi-sync" && auth.actor.workspaceId && auth.actor.workspaceId !== "default") {
    params.set("workspace_id", auth.actor.workspaceId);
  }
  if (typeof body.projectId === "string" && body.projectId.trim()) {
    params.set("project_id", body.projectId.trim());
  }
  if (typeof body.date === "string" && body.date.trim()) {
    params.set("date", body.date.trim());
  }
  if (typeof body.endDate === "string" && body.endDate.trim()) {
    params.set("end_date", body.endDate.trim());
  }
  if (typeof body.topN === "number" && Number.isFinite(body.topN)) {
    params.set("top_n", String(Math.max(1, Math.min(100, Math.round(body.topN)))));
  }
  if (body.syncNotion === true) {
    params.set("sync_notion", "true");
  }

  const qs = params.toString();
  const res = await callCoolTrafficApi(`/run/${job}${qs ? `?${qs}` : ""}`, {
    method: "POST",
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
