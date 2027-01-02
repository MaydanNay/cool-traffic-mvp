import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { isBitrixEnabled, reconcileBitrix24 } from "@/lib/bitrix24";

export async function POST(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const enabled = await isBitrixEnabled();
  if (!enabled) {
    return NextResponse.json({ error: "Битрикс24 выключен" }, { status: 404 });
  }

  try {
    const result = await reconcileBitrix24();
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error || "Ошибка сверки с Битрикс24" },
        { status: 502 }
      );
    }
    return NextResponse.json(result);
  } catch (error) {
    console.error("[agent-web/bitrix/reconcile]", error);
    return NextResponse.json({ error: "Не удалось выполнить сверку" }, { status: 500 });
  }
}
