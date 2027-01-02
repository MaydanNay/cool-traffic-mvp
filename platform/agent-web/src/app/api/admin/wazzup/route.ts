import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import {
  getWazzupConnectionStatus,
  registerWazzupWebhooks,
} from "@/lib/wazzup";

export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  return NextResponse.json({ wazzup: getWazzupConnectionStatus() });
}

/** Subscribe agent-web URL in Wazzup (PATCH /v3/webhooks). */
export async function POST(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const result = await registerWazzupWebhooks();
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    wazzup: getWazzupConnectionStatus(),
  });
}
