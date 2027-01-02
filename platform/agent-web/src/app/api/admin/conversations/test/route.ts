import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { createTestConversation } from "@/lib/conversations";

export async function POST(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const conversation = await createTestConversation();
    return NextResponse.json({ conversation });
  } catch (error) {
    console.error("[agent-web/conversations/test]", error);
    return NextResponse.json({ error: "Не удалось создать тест-чат" }, { status: 500 });
  }
}
