import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { getCoolTrafficServiceUrl } from "@/lib/cool-traffic-proxy";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const format = url.searchParams.get("format") === "csv" ? "csv" : "json";
  const projectId = (url.searchParams.get("project_id") || "").trim();
  const params = new URLSearchParams({ format });
  if (projectId) params.set("project_id", projectId);
  if (auth.actor.workspaceId && auth.actor.workspaceId !== "default") {
    params.set("workspace_id", auth.actor.workspaceId);
  }

  const baseUrl = getCoolTrafficServiceUrl();
  const apiKey = (process.env.COOL_TRAFFIC_API_KEY || "").trim();
  const headers: Record<string, string> = {};
  if (apiKey) headers["X-API-Key"] = apiKey;

  try {
    const res = await fetch(`${baseUrl}/playbooks/export?${params.toString()}`, {
      headers,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const text = await res.text();
    if (!res.ok) {
      return NextResponse.json({ error: `HTTP ${res.status}` }, { status: res.status });
    }
    if (format === "csv") {
      return new NextResponse(text, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="creative_playbooks.csv"',
        },
      });
    }
    return new NextResponse(text, {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Сервис cool-traffic-mvp недоступен: ${err instanceof Error ? err.message : String(err)}` },
      { status: 503 }
    );
  }
}
