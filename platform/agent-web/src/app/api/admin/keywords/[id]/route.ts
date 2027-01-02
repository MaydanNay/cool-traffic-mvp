import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { parseKeywordInput, toKeywordDTO } from "@/lib/keywords";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

export async function PUT(request: Request, context: RouteContext) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!id?.trim()) {
      return NextResponse.json({ error: "id обязателен" }, { status: 400 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }

    const parsed = parseKeywordInput(body);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    const existing = await prisma.agentKeyword.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "Не найдено" }, { status: 404 });
    }

    const row = await prisma.agentKeyword.update({
      where: { id },
      data: {
        enabled: parsed.data.enabled,
        keyword: parsed.data.keyword,
        matchMode: parsed.data.matchMode,
        message: parsed.data.message,
        link: parsed.data.link,
        ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
        ...(parsed.data.clearFile
          ? {
              fileName: null,
              fileMimeType: null,
              fileData: null,
              fileSize: null,
            }
          : {}),
      },
    });

    return NextResponse.json({ keyword: toKeywordDTO(row) });
  } catch (error) {
    console.error("[agent-web/api/admin/keywords PUT]", error);
    return NextResponse.json({ error: "Не удалось сохранить ключевое слово" }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!id?.trim()) {
      return NextResponse.json({ error: "id обязателен" }, { status: 400 });
    }

    try {
      await prisma.agentKeyword.delete({ where: { id } });
    } catch {
      return NextResponse.json({ error: "Не найдено" }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[agent-web/api/admin/keywords DELETE]", error);
    return NextResponse.json({ error: "Не удалось удалить ключевое слово" }, { status: 500 });
  }
}
