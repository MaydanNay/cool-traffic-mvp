import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  deleteWorkspaceQuiz,
  listWorkspaceQuizzes,
  saveWorkspaceQuiz,
} from "@/lib/quiz-store";

export const dynamic = "force-dynamic";

const MAX_SAVE_BYTES = 32_000;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Конструктор квизов доступен только администратору и менеджеру" },
      { status: 403 }
    );
  }

  const quizzes = await listWorkspaceQuizzes(auth.actor.workspaceId);
  return NextResponse.json({ workspaceId: auth.actor.workspaceId, quizzes });
}

export async function POST(request: Request) {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ error: "Не удалось прочитать запрос" }, { status: 400 });
  }
  if (rawText.length > MAX_SAVE_BYTES) {
    return NextResponse.json({ error: "Слишком большой размер квиза" }, { status: 413 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const auth = await authorizeCrmFromRequest(
    request,
    typeof body.workspaceId === "string" ? body.workspaceId : null
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Недостаточно прав для сохранения квиза" },
      { status: 403 }
    );
  }

  const saved = await saveWorkspaceQuiz(
    auth.actor.workspaceId,
    body.quiz,
    auth.actor.email,
    typeof body.previousSlug === "string" || body.previousSlug === null ? body.previousSlug : undefined
  );
  if (!saved.ok) {
    return NextResponse.json({ error: saved.error }, { status: saved.status });
  }

  const quizzes = await listWorkspaceQuizzes(auth.actor.workspaceId);
  return NextResponse.json({ ok: true, quiz: saved.quiz, quizzes });
}

export async function DELETE(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(
    request,
    url.searchParams.get("workspaceId")
  );
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (auth.actor.role === "viewer") {
    return NextResponse.json(
      { error: "Недостаточно прав для удаления квиза" },
      { status: 403 }
    );
  }

  const slug = (url.searchParams.get("slug") || "").trim();
  if (!slug) {
    return NextResponse.json({ error: "Укажите slug квиза" }, { status: 400 });
  }

  const result = await deleteWorkspaceQuiz(
    auth.actor.workspaceId,
    slug,
    auth.actor.email
  );
  const quizzes = await listWorkspaceQuizzes(auth.actor.workspaceId);
  return NextResponse.json({ ...result, quizzes });
}
