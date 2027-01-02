import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import {
  MAX_KEYWORDS,
  parseKeywordInput,
  toKeywordDTO,
} from "@/lib/keywords";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const rows = await prisma.agentKeyword.findMany({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    return NextResponse.json({
      keywords: rows.map(toKeywordDTO),
    });
  } catch (error) {
    console.error("[agent-web/api/admin/keywords GET]", error);
    return NextResponse.json({ error: "Не удалось загрузить ключевые слова" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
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

    const count = await prisma.agentKeyword.count();
    if (count >= MAX_KEYWORDS) {
      return NextResponse.json(
        { error: `Максимум ${MAX_KEYWORDS} ключевых слов` },
        { status: 400 }
      );
    }

    const maxSort = await prisma.agentKeyword.aggregate({ _max: { sortOrder: true } });
    const sortOrder =
      parsed.data.sortOrder ?? (maxSort._max.sortOrder != null ? maxSort._max.sortOrder + 1 : 0);

    const row = await prisma.agentKeyword.create({
      data: {
        enabled: parsed.data.enabled,
        keyword: parsed.data.keyword,
        matchMode: parsed.data.matchMode,
        message: parsed.data.message,
        link: parsed.data.link,
        sortOrder,
      },
    });

    return NextResponse.json({ keyword: toKeywordDTO(row) }, { status: 201 });
  } catch (error) {
    console.error("[agent-web/api/admin/keywords POST]", error);
    return NextResponse.json({ error: "Не удалось создать ключевое слово" }, { status: 500 });
  }
}
