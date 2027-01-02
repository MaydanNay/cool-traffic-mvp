import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { AGENT_SETTINGS_ID } from "@/lib/agent-settings-defaults";
import { getOrCreateAgentSettings, toAgentSettingsDTO } from "@/lib/agent-settings";
import { DEFAULT_PROMPT_BASE } from "@/lib/sales-prompt";
import {
  assembleKnowledgeForPrompt,
  extractKnowledgeText,
  guessKnowledgeMime,
  isAllowedKnowledgeMime,
  MAX_KNOWLEDGE_DOCUMENTS,
  MAX_KNOWLEDGE_FILE_BYTES,
  validateKnowledgeBaseText,
} from "@/lib/knowledge";
import { prisma } from "@/lib/prisma";
import { reindexKnowledgeRagOnAgent } from "@/lib/agent-client";

function docToDto(row: {
  id: string;
  title: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  textExtract: string | null;
  status: string;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  const extract = row.textExtract || "";
  return {
    id: row.id,
    title: row.title,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    error: row.error,
    charCount: extract.length,
    preview: extract.slice(0, 280),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** List knowledge card + documents. */
export async function GET(request: Request) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const [settings, documents] = await Promise.all([
      getOrCreateAgentSettings(),
      prisma.knowledgeDocument.findMany({
        orderBy: { createdAt: "desc" },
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
      }),
    ]);

    const assembled = assembleKnowledgeForPrompt(
      settings.knowledgeBase,
      documents.map((d) => ({
        filename: d.filename,
        title: d.title,
        textExtract: d.textExtract,
        status: d.status,
      }))
    );

    return NextResponse.json({
      knowledgeBase: settings.knowledgeBase,
      documents: documents.map(docToDto),
      /** Always-on block the sales agent receives: catalog + card. Files load per product. */
      assembled,
      assembledChars: assembled.length,
      limits: {
        maxFileBytes: MAX_KNOWLEDGE_FILE_BYTES,
        maxDocuments: MAX_KNOWLEDGE_DOCUMENTS,
      },
    });
  } catch (error) {
    console.error("[agent-web/api/admin/knowledge GET]", error);
    return NextResponse.json({ error: "Не удалось загрузить базу знаний" }, { status: 500 });
  }
}

/** Update the always-in-prompt knowledge card text. */
export async function PUT(request: Request) {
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

    const record = body as { knowledgeBase?: unknown };
    if (typeof record.knowledgeBase !== "string") {
      return NextResponse.json({ error: "knowledgeBase должен быть строкой" }, { status: 400 });
    }
    const validated = validateKnowledgeBaseText(record.knowledgeBase);
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }

    const settings = await prisma.agentSettings.upsert({
      where: { id: AGENT_SETTINGS_ID },
      create: {
        id: AGENT_SETTINGS_ID,
        promptBase: DEFAULT_PROMPT_BASE,
        knowledgeBase: validated.text,
      },
      update: { knowledgeBase: validated.text },
    });

    return NextResponse.json({ settings: toAgentSettingsDTO(settings) });
  } catch (error) {
    console.error("[agent-web/api/admin/knowledge PUT]", error);
    return NextResponse.json({ error: "Не удалось сохранить базу знаний" }, { status: 500 });
  }
}

/** Upload a knowledge file (multipart). */
export async function POST(request: Request) {
  try {
    const auth = await authorizeConsole(request, "configure");
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Нужен файл (поле file)" }, { status: 400 });
    }

    const filename = (file.name || "file").slice(0, 180);
    const mimeType = guessKnowledgeMime(filename, file.type || "");
    if (!isAllowedKnowledgeMime(mimeType, filename)) {
      return NextResponse.json(
        { error: "Тип не поддерживается. Разрешены: txt, md, csv, json, pdf, jpg, png" },
        { status: 400 }
      );
    }
    if (file.size <= 0 || file.size > MAX_KNOWLEDGE_FILE_BYTES) {
      return NextResponse.json(
        { error: `Размер файла: до ${Math.round(MAX_KNOWLEDGE_FILE_BYTES / (1024 * 1024))} МБ` },
        { status: 400 }
      );
    }

    const ab = await file.arrayBuffer();
    const bytes = Buffer.from(ab);
    // Extract before the DB write so a broken PDF does not take a slot as PENDING forever.
    const extracted = await extractKnowledgeText({ bytes, mimeType, filename });

    const title =
      typeof form.get("title") === "string" && String(form.get("title")).trim()
        ? String(form.get("title")).trim().slice(0, 180)
        : filename.replace(/\.[^.]+$/, "") || filename;

    try {
      const row = await prisma.$transaction(async (tx) => {
        const count = await tx.knowledgeDocument.count();
        if (count >= MAX_KNOWLEDGE_DOCUMENTS) {
          throw new Error(`MAX_DOCS:${MAX_KNOWLEDGE_DOCUMENTS}`);
        }
        return tx.knowledgeDocument.create({
          data: {
            title,
            filename,
            mimeType,
            sizeBytes: bytes.length,
            // Keep bytes only when extract failed (retry later); READY rows store text only.
            data: extracted.ok ? null : bytes,
            textExtract: extracted.ok ? extracted.text : null,
            status: extracted.ok ? "READY" : "FAILED",
            error: extracted.ok ? null : extracted.error,
          },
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
      });
      let rag: unknown = null;
      if (row.status === "READY") {
        try {
          const indexed = await reindexKnowledgeRagOnAgent({
            documentId: row.id,
            force: true,
          });
          if (indexed.ok) rag = indexed.data;
        } catch {
          // Не блокируем загрузку файла, если фоновая индексация временно недоступна.
        }
      }
      return NextResponse.json(
        { document: docToDto(row), ...(rag ? { rag } : {}) },
        { status: 201 }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith("MAX_DOCS:")) {
        return NextResponse.json(
          { error: `Максимум ${MAX_KNOWLEDGE_DOCUMENTS} файлов` },
          { status: 400 }
        );
      }
      throw err;
    }
  } catch (error) {
    console.error("[agent-web/api/admin/knowledge POST]", error);
    return NextResponse.json({ error: "Не удалось загрузить файл" }, { status: 500 });
  }
}
