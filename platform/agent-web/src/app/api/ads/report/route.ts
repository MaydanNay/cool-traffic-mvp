import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { callCoolTrafficApi } from "@/lib/cool-traffic-proxy";

/** Экран «Реклама»: кампании, группы и объявления вместе с продажами. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const workspace = new URLSearchParams({ workspace_id: auth.actor.workspaceId });
  const params = new URLSearchParams(workspace);
  for (const key of ["project_id", "date_from", "date_to", "refresh"]) {
    const value = (url.searchParams.get(key) || "").trim();
    if (value) params.set(key, value);
  }

  for (const key of ["date_from", "date_to"]) {
    const value = params.get(key);
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return NextResponse.json({ error: "Дата нужна в виде 2026-12-28" }, { status: 400 });
    }
  }

  const [projects, report] = await Promise.all([
    callCoolTrafficApi(`/projects?${workspace}`),
    // Большие кабинеты Meta отдаёт постранично, обычных 25 секунд может не хватить
    callCoolTrafficApi(`/analytics/ads?${params}`, { timeoutMs: 90_000 }),
  ]);
  if (!report.ok) {
    const error =
      report.status === 404 && report.error === "Not Found"
        ? "Сервис рекламы устарел: обновите cool-traffic-mvp, в нём нет отчёта по кампаниям"
        : report.error;
    return NextResponse.json({ error }, { status: report.status });
  }
  return NextResponse.json({ projects: projects.ok ? projects.data : null, report: report.data });
}
