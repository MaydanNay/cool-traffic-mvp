import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { callSalesConsultant, type ChatAttachmentPayload } from "@/lib/agent-client";
import {
  buildWhatsAppSandboxTrace,
  type SandboxStage,
} from "@/lib/whatsapp-sandbox";

export const maxDuration = 90;

function normalizeTestUserId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return String(Math.trunc(value));
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{1,20}$/.test(trimmed)) return trimmed;
  }
  return null;
}

const ALLOWED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "text/json",
]);

function normalizeAttachments(raw: unknown): {
  attachments: ChatAttachmentPayload[];
  error?: string;
} {
  if (raw == null) return { attachments: [] };
  if (!Array.isArray(raw)) {
    return { attachments: [], error: "Некорректные вложения" };
  }
  if (raw.length > 20) {
    return { attachments: [], error: "Максимум 20 вложений" };
  }

  const out: ChatAttachmentPayload[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      return { attachments: [], error: "Некорректное вложение" };
    }
    const rec = item as Record<string, unknown>;
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim().slice(0, 180)
        : "file";
    let mimeType =
      typeof rec.mimeType === "string" && rec.mimeType.trim()
        ? rec.mimeType.trim().toLowerCase()
        : "";
    if (mimeType === "image/jpg") mimeType = "image/jpeg";
    let dataBase64 = typeof rec.dataBase64 === "string" ? rec.dataBase64.trim() : "";
    const comma = dataBase64.indexOf(",");
    if (dataBase64.startsWith("data:") && comma !== -1) {
      dataBase64 = dataBase64.slice(comma + 1);
    }
    if (!mimeType || !dataBase64) {
      return { attachments: [], error: `Пустое вложение: ${name}` };
    }
    if (!ALLOWED_MIME.has(mimeType) && !mimeType.startsWith("text/")) {
      return { attachments: [], error: `Тип не поддерживается: ${name}` };
    }
    // ~3.5MB decoded ≈ base64 length ~4.7M
    if (dataBase64.length > 4_700_000) {
      return { attachments: [], error: `Файл слишком большой: ${name}` };
    }
    out.push({ name, mimeType, dataBase64 });
  }
  return { attachments: out };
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

    const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const message = typeof record.message === "string" ? record.message.trim() : "";
    const userId = normalizeTestUserId(record.userId);
    const parsed = normalizeAttachments(record.attachments);
    const rawSandbox =
      record.sandbox && typeof record.sandbox === "object" && !Array.isArray(record.sandbox)
        ? (record.sandbox as Record<string, unknown>)
        : null;
    const sandboxEnabled = rawSandbox?.enabled === true;

    if (parsed.error) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }
    if (message.length > 4000) {
      return NextResponse.json({ error: "Некорректное сообщение" }, { status: 400 });
    }
    if (!message && parsed.attachments.length === 0) {
      return NextResponse.json(
        { error: "Нужно сообщение или вложение" },
        { status: 400 }
      );
    }
    if (!userId) {
      return NextResponse.json({ error: "Нужен тестовый userId" }, { status: 400 });
    }

    // Keep test chats in a reserved numeric range so they don't collide with Telegram ids.
    const testUserId = userId.startsWith("9") ? userId : `9${userId}`.slice(0, 20);

    const result = await callSalesConsultant({
      message,
      userId: testUserId,
      channel: "test",
      platformUserId: testUserId,
      attachments: parsed.attachments,
      bypassDisabled: true,
    });
    if (!result.ok) {
      return NextResponse.json(
        {
          error: result.error,
          reply: result.reply,
          disabled: result.disabled,
        },
        { status: result.status >= 400 ? result.status : 502 }
      );
    }

    if (result.silent) {
      return NextResponse.json({
        reply: "",
        silent: true,
        suggestApply: false,
        qualified: false,
        model: "keyword",
      });
    }

    const qualified = Boolean(result.qualified);
    const qualificationReason = result.qualificationReason || undefined;
    const prevStageRaw = rawSandbox?.previousStage;
    const previousStage: SandboxStage =
      prevStageRaw === "in_progress" || prevStageRaw === "qualified"
        ? prevStageRaw
        : "new";

    const sandboxTrace = sandboxEnabled
      ? buildWhatsAppSandboxTrace({
          testUserId,
          phone: typeof rawSandbox?.phone === "string" ? rawSandbox.phone : undefined,
          adId: typeof rawSandbox?.adId === "string" ? rawSandbox.adId : undefined,
          campaignId:
            typeof rawSandbox?.campaignId === "string"
              ? rawSandbox.campaignId
              : undefined,
          ctwaClid:
            typeof rawSandbox?.ctwaClid === "string" ? rawSandbox.ctwaClid : undefined,
          adHeadline:
            typeof rawSandbox?.adHeadline === "string"
              ? rawSandbox.adHeadline
              : undefined,
          previousStage,
          alreadyQualified: rawSandbox?.alreadyQualified === true,
          qualified,
          qualificationReason,
        })
      : undefined;

    return NextResponse.json({
      reply: result.reply,
      suggestApply: result.suggestApply,
      qualified,
      ...(qualificationReason ? { qualificationReason } : {}),
      model: result.model,
      ...(result.keywordFile
        ? { keywordFileName: result.keywordFile.name }
        : {}),
      ...(sandboxTrace ? { sandboxTrace } : {}),
    });
  } catch (error) {
    console.error("[agent-web/api/admin/consultant-chat]", error);
    return NextResponse.json({ error: "Не удалось получить ответ" }, { status: 500 });
  }
}
