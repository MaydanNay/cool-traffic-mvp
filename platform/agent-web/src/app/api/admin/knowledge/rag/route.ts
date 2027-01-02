import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import {
  getKnowledgeRagStatusFromAgent,
  reindexKnowledgeRagOnAgent,
  searchKnowledgeRagOnAgent,
} from "@/lib/agent-client";

/**
 * Статус RAG-индекса (количество чанков, документов и режим поиска).
 */
export async function GET(request: Request) {
  const auth = await authorizeConsole(request, "configure");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const result = await getKnowledgeRagStatusFromAgent();
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.statusCode });
  }
  return NextResponse.json(result.status);
}

/**
 * Переиндексация документов или тестовый RAG-поиск из админки «AI-продавец».
 */
export async function POST(request: Request) {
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

  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const action = typeof record.action === "string" ? record.action : "";

  if (action === "reindex") {
    const documentId =
      typeof record.documentId === "string" && record.documentId.trim()
        ? record.documentId.trim()
        : undefined;
    const force = record.force === true;
    const result = await reindexKnowledgeRagOnAgent({ documentId, force });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.statusCode });
    }
    return NextResponse.json(result.data);
  }

  if (action === "search") {
    const query = typeof record.query === "string" ? record.query.trim() : "";
    if (!query || query.length > 500) {
      return NextResponse.json(
        { error: "Запрос должен быть от 1 до 500 символов" },
        { status: 400 }
      );
    }
    const rawTopK = Number(record.topK);
    const topK = Number.isFinite(rawTopK)
      ? Math.min(12, Math.max(1, Math.trunc(rawTopK)))
      : 6;
    const result = await searchKnowledgeRagOnAgent({ query, topK });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.statusCode });
    }
    return NextResponse.json({
      query: result.query,
      mode: result.mode,
      chunks: result.chunks,
    });
  }

  return NextResponse.json({ error: "Неизвестное действие" }, { status: 400 });
}
