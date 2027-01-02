import { NextResponse } from "next/server";
import { authorizeConsole } from "@/lib/console-auth";
import { transcribeAudioForAgent } from "@/lib/agent-client";
import {
  loadInboxAttachmentMedia,
  readInboxAttachmentMeta,
} from "@/lib/inbox-media";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const maxDuration = 90;

/**
 * On-demand Whisper for an inbox voice attachment (e.g. old Instagram audioclip).
 * Persists transcript into message content + meta.transcript.
 */
export async function POST(
  request: Request,
  context: {
    params: Promise<{ id: string; messageId: string }>;
  }
) {
  const auth = await authorizeConsole(request, "read");
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { id, messageId } = await context.params;
  if (!id || !messageId) {
    return NextResponse.json({ error: "Invalid params" }, { status: 400 });
  }

  let body: { index?: unknown } = {};
  try {
    body = (await request.json()) as { index?: unknown };
  } catch {
    body = {};
  }
  const index = typeof body.index === "number" ? body.index : 0;
  if (!Number.isFinite(index) || index < 0 || index > 19) {
    return NextResponse.json({ error: "Invalid index" }, { status: 400 });
  }

  const message = await prisma.agentMessage.findFirst({
    where: {
      id: messageId,
      conversationId: id,
      conversation: { workspaceId: auth.actor.workspaceId },
    },
    select: { id: true, content: true, meta: true },
  });
  if (!message) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const meta =
    message.meta && typeof message.meta === "object" && !Array.isArray(message.meta)
      ? (message.meta as Record<string, unknown>)
      : {};

  const existing =
    typeof meta.transcript === "string" && meta.transcript.trim()
      ? meta.transcript.trim()
      : extractTranscriptFromContent(message.content);
  if (existing) {
    return NextResponse.json({ text: existing, cached: true });
  }

  // Распознавание платное и меняет сообщение: наблюдатель видит только готовый текст
  if (auth.actor.role === "viewer") {
    return NextResponse.json({ error: "У вас доступ только для просмотра" }, { status: 403 });
  }

  const attachment = readInboxAttachmentMeta(message.meta, index);
  if (!attachment?.sourceRef) {
    return NextResponse.json({ error: "Нет голосового вложения" }, { status: 404 });
  }

  // Direct download — do not HTTP-loopback to /media (breaks behind TLS termination).
  const loaded = await loadInboxAttachmentMedia(attachment);
  if (!loaded.ok) {
    console.error("[transcribe] media load failed", loaded.error);
    return NextResponse.json(
      { error: "Не удалось скачать голосовое для транскрибации" },
      { status: loaded.status }
    );
  }

  const { bytes, contentType, filename } = loaded.media;
  if (!bytes.byteLength) {
    return NextResponse.json({ error: "Пустой файл" }, { status: 400 });
  }

  const whisperName = whisperFilename(filename, contentType);
  const dataBase64 = bytes.toString("base64");

  const tr = await transcribeAudioForAgent({
    dataBase64,
    filename: whisperName,
  });
  if (!tr.ok) {
    console.error("[transcribe] whisper failed", tr.error, {
      filename: whisperName,
      bytes: bytes.byteLength,
      contentType,
    });
    return NextResponse.json({ error: tr.error }, { status: 502 });
  }

  const transcript = tr.text;
  const nextContent = mergeTranscriptIntoContent(message.content, transcript);
  const nextMeta = { ...meta, transcript };

  await prisma.agentMessage.update({
    where: { id: messageId },
    data: {
      content: nextContent,
      meta: nextMeta,
    },
  });

  return NextResponse.json({ text: transcript, cached: false });
}

function whisperFilename(name: string, contentType: string): string {
  const lower = (name || "").toLowerCase();
  if (/\.(mp3|mp4|mpeg|mpga|m4a|wav|webm|ogg|flac|oga|mov)$/i.test(lower)) {
    return name.slice(0, 180);
  }
  if (contentType.includes("ogg")) return "voice.ogg";
  if (contentType.includes("mpeg") || contentType.includes("mp3")) return "voice.mp3";
  if (contentType.includes("wav")) return "voice.wav";
  if (contentType.includes("webm")) return "voice.webm";
  return "voice.mp4";
}

function extractTranscriptFromContent(content: string): string | null {
  const m = content.match(/\[(?:голосовое|аудио)\]:\s*([\s\S]+)$/i);
  if (!m?.[1]) return null;
  const text = m[1].trim();
  return text || null;
}

function mergeTranscriptIntoContent(content: string, transcript: string): string {
  const cleaned = content
    .replace(/\[(?:голосовое|аудио)(?:\s*[—\-:].*)?\]/gi, "")
    .replace(/\n?\[Вложения:[^\]]*\]\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
  const line = `[голосовое]: ${transcript}`;
  if (!cleaned) return line;
  if (/\[(?:голосовое|аудио)\]:/i.test(content)) {
    return content.replace(/\[(?:голосовое|аудио)\]:\s*[\s\S]*$/i, line);
  }
  return `${cleaned}\n${line}`;
}
