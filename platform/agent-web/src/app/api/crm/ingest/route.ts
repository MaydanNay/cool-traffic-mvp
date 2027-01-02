import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import { ingestCrmLeadEvent } from "@/lib/crm-service";

const ALLOWED_SOURCES = new Set(["whatsapp", "instagram", "web", "meta_leadgen"]);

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
  if (auth.actor.role === "viewer") {
    return NextResponse.json({ error: "Роль viewer не может создавать лиды" }, { status: 403 });
  }

  const eventId = typeof record.eventId === "string" ? record.eventId.trim() : "";
  const source = typeof record.source === "string" ? record.source.trim() : "";
  if (!eventId || !ALLOWED_SOURCES.has(source)) {
    return NextResponse.json(
      { error: "Поля eventId и source (whatsapp|instagram|web|meta_leadgen) обязательны" },
      { status: 400 }
    );
  }

  const res = await ingestCrmLeadEvent({
    workspaceId: auth.actor.workspaceId,
    eventId,
    source: source as "whatsapp" | "instagram" | "web" | "meta_leadgen",
    platformUserId: typeof record.platformUserId === "string" ? record.platformUserId : undefined,
    name: typeof record.name === "string" ? record.name : undefined,
    phone: typeof record.phone === "string" ? record.phone : undefined,
    email: typeof record.email === "string" ? record.email : undefined,
    username: typeof record.username === "string" ? record.username : undefined,
    adId: typeof record.adId === "string" ? record.adId : undefined,
    campaignId: typeof record.campaignId === "string" ? record.campaignId : undefined,
    ctwaClid: typeof record.ctwaClid === "string" ? record.ctwaClid : undefined,
    title: typeof record.title === "string" ? record.title : undefined,
    notes: typeof record.notes === "string" ? record.notes : undefined,
  });

  return NextResponse.json({ ok: true, ...res });
}
