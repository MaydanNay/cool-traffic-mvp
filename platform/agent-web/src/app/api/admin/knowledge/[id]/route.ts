import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

/** Full extracted text for admin review («что увидел парсер»). */
export async function GET(request: Request, context: RouteContext) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!id?.trim()) {
      return NextResponse.json({ error: "Некорректный id" }, { status: 400 });
    }

    const row = await prisma.knowledgeDocument.findUnique({
      where: { id: id.trim() },
      select: {
        id: true,
        title: true,
        filename: true,
        mimeType: true,
        sizeBytes: true,
        textExtract: true,
        status: true,
        error: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!row) {
      return NextResponse.json({ error: "Документ не найден" }, { status: 404 });
    }

    const text = row.textExtract || "";
    return NextResponse.json({
      document: {
        id: row.id,
        title: row.title,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        status: row.status,
        error: row.error,
        charCount: text.length,
        text,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      },
    });
  } catch (error) {
    console.error("[agent-web/api/admin/knowledge GET id]", error);
    return NextResponse.json({ error: "Не удалось загрузить документ" }, { status: 500 });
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
      return NextResponse.json({ error: "Некорректный id" }, { status: 400 });
    }

    try {
      await prisma.knowledgeDocument.delete({ where: { id: id.trim() } });
    } catch {
      return NextResponse.json({ error: "Документ не найден" }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[agent-web/api/admin/knowledge DELETE]", error);
    return NextResponse.json({ error: "Не удалось удалить файл" }, { status: 500 });
  }
}
