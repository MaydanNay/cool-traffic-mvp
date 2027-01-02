import { NextResponse } from "next/server";
import {
  afterInbound,
  runInboundMessage,
  withDurableWebhook,
} from "@/lib/inbound-delivery";
import { registerInboundFlushHandler } from "@/lib/inbound-queue";
import { markOutboundSending } from "@/lib/inbound-store";
import {
  callSalesConsultant,
  transcribeAudioForAgent,
  type ChatAttachmentPayload,
  type ReplyToPayload,
} from "@/lib/agent-client";
import { getOrCreateAgentSettings } from "@/lib/agent-settings";
import { hydrateMetaChannelCreds } from "@/lib/meta-channel-creds";
import {
  enqueueInboundDebounce,
  normalizeInboundDebounceMs,
  withOutboundSerial,
} from "@/lib/inbound-debounce";
import {
  abandonAssistantDelivery,
  confirmAssistantDelivery,
  isExternalUserInHumanMode,
} from "@/lib/conversations";
import { attachIgMidToLatestMessage } from "@/lib/instagram-reply";
import { resolveWhatsAppReplyQuote } from "@/lib/whatsapp-reply";
import {
  areWhatsAppCredentialsConfigured,
  claimWhatsAppMessageId,
  downloadWhatsAppMedia,
  extractInboundWhatsAppTexts,
  MAX_WA_AUDIO_BYTES,
  sendWhatsAppTextMessage,
  UNSUPPORTED_VIDEO_REPLY,
  verifyWhatsAppSignature,
  verifyWhatsAppWebhookToken,
  whatsappSenderToAgentUserId,
} from "@/lib/whatsapp";
import {
  buildDeterministicWaIgEventId,
  sendEventToCoolTraffic,
} from "@/lib/cool-traffic-client";
import { autoQualifyCrmDealByChannel, ingestCrmLeadEvent } from "@/lib/crm-service";

export const runtime = "nodejs";
export const maxDuration = 300;

type WaDebounceItem = {
  from: string;
  agentUserId: string;
  displayName?: string;
  mid?: string;
  message: string;
  attachments: ChatAttachmentPayload[];
  replyTo?: ReplyToPayload;
  forcedReply?: string;
};

/** True when the burst has real user words (not only media placeholders). */
function hasSubstantialUserText(text: string): boolean {
  return Boolean(
    text
      .replace(
        /\[(фото|файл|видео|gif|голосовое|аудио|стикер|вложение|документ|геолокация|контакт|реакция|кнопка|ответ меню|сообщение)[^\]]*\]/gi,
        ""
      )
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
  );
}

async function flushWhatsAppBurst(items: WaDebounceItem[]): Promise<void> {
  if (!items.length) return;
  const first = items[0];
  return withOutboundSerial(`whatsapp:${first.from}`, () =>
    flushWhatsAppBurstLocked(items)
  );
}

async function flushWhatsAppBurstLocked(items: WaDebounceItem[]): Promise<void> {
  const first = items[0];
  const from = first.from;
  const agentUserId = first.agentUserId;
  const displayName =
    [...items].reverse().find((i) => i.displayName)?.displayName || first.displayName;

  const message = items
    .map((i) => i.message.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);

  const attachments = items.flatMap((i) => i.attachments).slice(0, 20);
  const replyTo = [...items].reverse().find((i) => i.replyTo)?.replyTo;
  const platformMessageId = [...items].reverse().find((i) => i.mid)?.mid;
  const forcedCandidate = items.find((i) => i.forcedReply)?.forcedReply;
  const forcedReply =
    forcedCandidate && !hasSubstantialUserText(message) ? forcedCandidate : undefined;

  if (!message && attachments.length === 0 && !forcedReply) return;

  const result = await callSalesConsultant({
    message: message || (forcedReply ? "[видео]" : "[вложение]"),
    userId: agentUserId,
    channel: "whatsapp",
    platformUserId: from,
    displayName,
    // Cloud API `from` is the WhatsApp phone number (digits).
    contactPhone: from,
    attachments: attachments.length ? attachments : undefined,
    forcedReply,
    platformMessageId,
    replyTo,
  });
  if (result.ok && result.qualified) {
    await autoQualifyCrmDealByChannel({
      channel: "whatsapp",
      platformUserId: from,
      phone: from,
      reason: result.qualificationReason,
    }).catch((err) =>
      console.error("[whatsapp webhook] auto-qualify failed", err)
    );
  }
  if (!result.ok && result.handoff) {
    return;
  }
  if (result.ok && result.silent) {
    return;
  }
  // Operator may have claimed the thread after agent returned 200.
  if (await isExternalUserInHumanMode("whatsapp", agentUserId)) {
    await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
    return;
  }
  const reply = result.ok
    ? result.reply
    : result.reply ||
      "AI-менеджер временно недоступен. Оставьте заявку — менеджер ответит лично.";

  const text =
    reply.trim() ||
    (result.ok && result.keywordFile
      ? `Файл: ${result.keywordFile.name}`
      : "");
  if (!text.trim()) {
    await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
    return;
  }

  markOutboundSending();
  const sent = await sendWhatsAppTextMessage({ to: from, text });
  if (!sent.ok) {
    console.error("[whatsapp webhook] send failed", sent.error, { from });
    await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  } else {
    await confirmAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
    if (sent.messageId && result.conversationId) {
      await attachIgMidToLatestMessage({
        conversationId: result.conversationId,
        role: "assistant",
        igMid: sent.messageId,
      }).catch((err) =>
        console.error("[whatsapp webhook] attach assistant mid failed", err)
      );
    }
  }
}

/** Meta WhatsApp Cloud API webhook verification. */
export async function GET(request: Request) {
  await hydrateMetaChannelCreds();
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  let verified = verifyWhatsAppWebhookToken(mode, token);
  if (!verified && mode === "subscribe" && token) {
    await hydrateMetaChannelCreds(true);
    verified = verifyWhatsAppWebhookToken(mode, token);
  }
  if (!verified || !challenge) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return new NextResponse(challenge, {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  });
}

async function verifyWhatsAppPrePersist(
  rawBody: string,
  request: Request
): Promise<Response | null> {
  const settings = await getOrCreateAgentSettings();
  // При выключенном канале возвращаем 200 без раскрытия причины в публичном ответе.
  if (!settings.whatsappEnabled || !areWhatsAppCredentialsConfigured()) {
    return NextResponse.json({ ok: true });
  }
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyWhatsAppSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }
  return null;
}

/** Inbound WhatsApp messages → sales consultant → reply. */
export async function POST(request: Request) {
  return withDurableWebhook("whatsapp", request, handleWhatsAppPost, {
    preVerify: verifyWhatsAppPrePersist,
  });
}

async function handleWhatsAppPost(request: Request) {
  const settings = await getOrCreateAgentSettings();
  if (!settings.whatsappEnabled || !areWhatsAppCredentialsConfigured()) {
    return NextResponse.json({ ok: true });
  }

  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyWhatsAppSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const inbound = extractInboundWhatsAppTexts(payload);

  afterInbound(async () => {
    const coolTrafficTasks: Promise<unknown>[] = [];
    await Promise.allSettled(
      inbound.map((inboundMessage) =>
        runInboundMessage(async () => {
        const {
          from,
          text,
          messageId,
          timestamp,
          displayName,
          media,
          replyToMid,
          hasUnsupportedVideo,
          referral,
        } = inboundMessage;
          if (!claimWhatsAppMessageId(messageId)) {
            return;
          }

          const eventTs =
            timestamp && /^\d+$/.test(timestamp)
              ? new Date(Number(timestamp) * 1000).toISOString()
              : new Date().toISOString();
          const waEventId = buildDeterministicWaIgEventId({
            source: "whatsapp",
            platformUserId: from,
            messageId,
            timestamp,
            text,
            rawReferral: referral?.rawReferral,
          });
          coolTrafficTasks.push(
            ingestCrmLeadEvent({
              eventId: waEventId,
              source: "whatsapp",
              platformUserId: from,
              name: displayName || undefined,
              phone: from,
              adId: referral?.adId,
              campaignId: referral?.campaignId,
              ctwaClid: referral?.ctwaClid,
            }).catch(() => {})
          );
          coolTrafficTasks.push(
            sendEventToCoolTraffic({
              event_id: waEventId,
              source: "whatsapp",
              event_type: "inbound_message",
              platform_user_id: from,
              phone: from,
              ad_id: referral?.adId,
              campaign_id: referral?.campaignId,
              ctwa_clid: referral?.ctwaClid,
              source_id: referral?.sourceId,
              timestamp: eventTs,
              raw_referral: referral?.rawReferral,
            }).catch(() => {})
          );

          const agentUserId = whatsappSenderToAgentUserId(from);
          const replyQuote = await resolveWhatsAppReplyQuote({
            externalUserId: agentUserId,
            platformUserId: from,
            replyToMid,
          });

          const voiceBits: string[] = [];
          const attachments: ChatAttachmentPayload[] = [];
          let foundUnsupportedVideo = hasUnsupportedVideo;
          let cleanedText = text;

          if (media?.kind === "audio" && media.mediaId) {
            const downloaded = await downloadWhatsAppMedia({
              mediaId: media.mediaId,
              maxBytes: MAX_WA_AUDIO_BYTES,
              fallbackName: media.voice ? "voice.ogg" : "audio.ogg",
            });
            const inboxMime = media.mimeType || "audio/ogg";
            attachments.push({
              name: downloaded?.name || (media.voice ? "voice.ogg" : "audio.ogg"),
              mimeType: inboxMime,
              dataBase64: "AA==",
              sourceRef: media.mediaId,
              source: "whatsapp",
            });
            if (downloaded) {
              const tr = await transcribeAudioForAgent({
                dataBase64: downloaded.dataBase64,
                filename: downloaded.name,
              });
              if (tr.ok) {
                voiceBits.push(`[голосовое]: ${tr.text}`);
              } else {
                console.error("[whatsapp webhook] voice transcribe failed", tr.error);
                voiceBits.push(
                  "[голосовое — не удалось распознать речь. Попросите пользователя написать текстом.]"
                );
              }
            } else {
              voiceBits.push("[голосовое — не удалось загрузить аудио]");
            }
            cleanedText = cleanedText
              .replace(/\[аудио\]/gi, "")
              .replace(/\[голосовое\]/gi, "")
              .replace(/\s+/g, " ")
              .trim();
          } else if (media?.kind === "image" && media.mediaId) {
            const downloaded = await downloadWhatsAppMedia({
              mediaId: media.mediaId,
              fallbackName: "whatsapp.jpg",
            });
            if (downloaded) {
              attachments.push({
                name: downloaded.name,
                mimeType: downloaded.mimeType,
                dataBase64: downloaded.dataBase64,
                sourceRef: downloaded.sourceRef,
                source: "whatsapp",
              });
              if (cleanedText === "[фото]") cleanedText = media.caption || "";
            }
          } else if (media?.kind === "sticker" && media.mediaId) {
            if (!media.animated) {
              const downloaded = await downloadWhatsAppMedia({
                mediaId: media.mediaId,
                fallbackName: "sticker.webp",
              });
              if (downloaded) {
                attachments.push({
                  name: downloaded.name,
                  mimeType: downloaded.mimeType || "image/webp",
                  dataBase64: downloaded.dataBase64,
                  sourceRef: downloaded.sourceRef,
                  source: "whatsapp",
                });
              }
            }
          } else if (media?.kind === "document" && media.mediaId) {
            const mime = (media.mimeType || "").toLowerCase();
            const name = media.filename || "file";
            const isImage = mime.startsWith("image/");
            const isPdf = mime === "application/pdf" || name.toLowerCase().endsWith(".pdf");
            if (isImage || isPdf) {
              const downloaded = await downloadWhatsAppMedia({
                mediaId: media.mediaId,
                fallbackName: name,
              });
              if (downloaded) {
                attachments.push({
                  name: downloaded.name,
                  mimeType: isPdf ? "application/pdf" : downloaded.mimeType,
                  dataBase64: downloaded.dataBase64,
                  sourceRef: downloaded.sourceRef,
                  source: "whatsapp",
                });
                // Keep caption; drop redundant file label when binary is attached.
                if (media.caption) {
                  cleanedText = media.caption;
                }
              }
            }
          }

          const messageParts = [cleanedText, ...voiceBits].filter(Boolean);
          const userMessage = messageParts.join("\n").trim();

          const hasUserText =
            Boolean(
              cleanedText
                .replace(
                  /\[(фото|файл|видео|вложение|стикер|аудио|голосовое|геолокация|контакт|реакция)[^\]]*\]/gi,
                  ""
                )
                .trim()
            ) || voiceBits.some((b) => b.startsWith("[голосовое]:"));

          const canForceMediaRefusal =
            foundUnsupportedVideo &&
            !hasUserText &&
            attachments.length === 0 &&
            !voiceBits.some((b) => b.startsWith("[голосовое]:"));

          const item: WaDebounceItem = {
            from,
            agentUserId,
            displayName: displayName || undefined,
            mid: messageId,
            message:
              userMessage ||
              (attachments.length ? "" : foundUnsupportedVideo ? "[видео]" : "[вложение]"),
            attachments,
            replyTo: replyQuote || undefined,
            forcedReply: canForceMediaRefusal ? UNSUPPORTED_VIDEO_REPLY : undefined,
          };

          enqueueInboundDebounce(
            `whatsapp:${from}`,
            item,
            (batch) => flushWhatsAppBurst(batch),
            normalizeInboundDebounceMs({
              idleMs: settings.inboundIdleMs,
              maxWaitMs: settings.inboundMaxWaitMs,
            })
          );
        })
      )
    );
    if (coolTrafficTasks.length) {
      await Promise.allSettled(coolTrafficTasks);
    }
  });

  return NextResponse.json({ ok: true });
}

registerInboundFlushHandler("whatsapp", (items) => flushWhatsAppBurst(items as Parameters<typeof flushWhatsAppBurst>[0]));
