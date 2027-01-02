import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { MAX_KEYWORD_FILE_BYTES, toKeywordDTO } from "@/lib/keywords";
import {
  isAllowedKeywordFile,
  keywordFileContentLooksActive,
  keywordFileMatchesExtension,
  keywordFileResponseHeaders,
} from "@/lib/keyword-file-safety";
import { prisma } from "@/lib/prisma";

type RouteContext = { params: Promise<{ id: string }> };

/** Authenticated preview/download of a keyword attachment (admin UI). */
export async function GET(request: Request, context: RouteContext) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!id?.trim()) {
      return NextResponse.json({ error: "id обязателен" }, { status: 400 });
    }

    const row = await prisma.agentKeyword.findUnique({
      where: { id },
      select: {
        fileName: true,
        fileMimeType: true,
        fileData: true,
        fileSize: true,
      },
    });

    if (!row?.fileData?.length || !row.fileName) {
      return NextResponse.json({ error: "Файл не найден" }, { status: 404 });
    }

    const bytes = Buffer.from(row.fileData);

    return new NextResponse(bytes, {
      status: 200,
      headers: keywordFileResponseHeaders({
        fileName: row.fileName,
        storedMime: row.fileMimeType,
        byteLength: bytes.length,
        cacheControl: "private, max-age=60",
      }),
    });
  } catch (error) {
    console.error("[agent-web/api/admin/keywords/file GET]", error);
    return NextResponse.json({ error: "Не удалось открыть файл" }, { status: 500 });
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!id?.trim()) {
      return NextResponse.json({ error: "id обязателен" }, { status: 400 });
    }

    const existing = await prisma.agentKeyword.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "Не найдено" }, { status: 404 });
    }

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Нужен файл (поле file)" }, { status: 400 });
    }

    if (file.size <= 0) {
      return NextResponse.json({ error: "Файл пустой" }, { status: 400 });
    }
    if (file.size > MAX_KEYWORD_FILE_BYTES) {
      return NextResponse.json(
        { error: `Файл слишком большой (макс. ${Math.floor(MAX_KEYWORD_FILE_BYTES / (1024 * 1024))} МБ)` },
        { status: 400 }
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const fileName = (file.name || "file").slice(0, 180);
    const fileMimeType = (file.type || "application/octet-stream").slice(0, 120);

    if (
      !isAllowedKeywordFile(fileName, fileMimeType) ||
      keywordFileContentLooksActive(bytes) ||
      !keywordFileMatchesExtension(fileName, bytes)
    ) {
      return NextResponse.json(
        {
          error:
            "Тип файла не поддерживается. Разрешены изображения, PDF, документы Office, txt, zip и rar.",
        },
        { status: 400 }
      );
    }

    const row = await prisma.agentKeyword.update({
      where: { id },
      data: {
        fileName,
        fileMimeType,
        fileData: bytes,
        fileSize: bytes.length,
      },
    });

    return NextResponse.json({ keyword: toKeywordDTO(row) });
  } catch (error) {
    console.error("[agent-web/api/admin/keywords/file POST]", error);
    return NextResponse.json({ error: "Не удалось загрузить файл" }, { status: 500 });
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

    const existing = await prisma.agentKeyword.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: "Не найдено" }, { status: 404 });
    }

    const row = await prisma.agentKeyword.update({
      where: { id },
      data: {
        fileName: null,
        fileMimeType: null,
        fileData: null,
        fileSize: null,
      },
    });

    return NextResponse.json({ keyword: toKeywordDTO(row) });
  } catch (error) {
    console.error("[agent-web/api/admin/keywords/file DELETE]", error);
    return NextResponse.json({ error: "Не удалось удалить файл" }, { status: 500 });
  }
}
