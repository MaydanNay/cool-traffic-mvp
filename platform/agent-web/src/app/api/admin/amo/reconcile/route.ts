import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if ((process.env.AMO_ENABLED || "").trim().toLowerCase() !== "true") {
    return NextResponse.json({ error: "amoCRM выключен" }, { status: 404 });
  }
  try {
    await prisma.amoSyncState.upsert({
      where: { key: "reconcile_requested" },
      create: { key: "reconcile_requested", value: { requestedAt: new Date().toISOString() } },
      update: { value: { requestedAt: new Date().toISOString() } },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[agent-web/amo/reconcile]", error);
    return NextResponse.json({ error: "Не удалось запросить сверку" }, { status: 500 });
  }
}
