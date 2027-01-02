import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  IMPORT_LEAD_SOURCE,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  parseLeadsFileText,
} from "@/lib/manual-leads";
import { upsertManualLeadsBatch } from "@/lib/manual-lead-upsert";

export const runtime = "nodejs";

/** Bulk import contacts from CSV / TSV / TXT (name,phone,email,username). */
export async function POST(request: Request) {
  try {
    const auth = await authorizeCrmFromRequest(
      request,
      new URL(request.url).searchParams.get("workspaceId")
    );
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    if (auth.actor.role === "viewer") {
      return NextResponse.json({ error: "Наблюдатель не может менять заявки" }, { status: 403 });
    }

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Нужен файл (поле file): CSV / TSV / TXT" },
        { status: 400 }
      );
    }
    if (file.size <= 0 || file.size > MAX_IMPORT_BYTES) {
      return NextResponse.json(
        {
          error: `Размер файла: до ${Math.round(MAX_IMPORT_BYTES / 1024)} КБ`,
        },
        { status: 400 }
      );
    }

    const name = (file.name || "").toLowerCase();
    if (
      !name.endsWith(".csv") &&
      !name.endsWith(".tsv") &&
      !name.endsWith(".txt") &&
      !name.endsWith(".text")
    ) {
      return NextResponse.json(
        { error: "Формат: .csv, .tsv или .txt" },
        { status: 400 }
      );
    }

    const text = await file.text();
    const { rows, errors } = parseLeadsFileText(text);
    if (!rows.length) {
      return NextResponse.json(
        {
          error: "Не удалось прочитать ни одной строки",
          parseErrors: errors.slice(0, 20),
        },
        { status: 400 }
      );
    }

    const stats = await upsertManualLeadsBatch(rows, IMPORT_LEAD_SOURCE, auth.actor.workspaceId);

    return NextResponse.json({
      ok: true,
      totalParsed: rows.length,
      created: stats.created,
      updated: stats.updated,
      failed: stats.failed,
      skippedParse: errors.length,
      parseErrors: errors.slice(0, 30),
      limits: { maxRows: MAX_IMPORT_ROWS, maxBytes: MAX_IMPORT_BYTES },
    });
  } catch (error) {
    console.error("[agent-web/api/admin/leads/import]", error);
    return NextResponse.json({ error: "Не удалось импортировать файл" }, { status: 500 });
  }
}
