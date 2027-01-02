import { after, NextResponse } from "next/server";
import {
  afterInbound,
  runInboundMessage,
  withDurableWebhook,
} from "@/lib/inbound-delivery";
import { registerInboundFlushHandler } from "@/lib/inbound-queue";
import { markOutboundSending } from "@/lib/inbound-store";
import {
  callSalesConsultant,
  type ChatAttachmentPayload,
} from "@/lib/agent-client";
import { getOrCreateAgentSettings } from "@/lib/agent-settings";
import {
  abandonAssistantDelivery,
  confirmAssistantDelivery,
  isExternalUserInHumanMode,
} from "@/lib/conversations";
import {
  enqueueInboundDebounce,
  normalizeInboundDebounceMs,
  withOutboundSerial,
} from "@/lib/inbound-debounce";
import { prisma } from "@/lib/prisma";
import { DEFAULT_WORKSPACE_ID } from "@/lib/workspace-modules";
import {
  buildDeterministicWaIgEventId,
  sendEventToCoolTraffic,
} from "@/lib/cool-traffic-client";
import { autoQualifyCrmDealByChannel, ingestCrmLeadEvent } from "@/lib/crm-service";
import {
  areWazzupCredentialsConfigured,
  claimWazzupMessageId,
  extractInboundWazzupMessages,
  getWazzupConfig,
  sendWazzupTextMessage,
  verifyWazzupWebhookSecret,
  wazzupChatToAgentUserId,
  type WazzupChatType,
  type WazzupPlatformMeta,
} from "@/lib/wazzup";

export const runtime = "nodejs";
export const maxDuration = 300;

type WazzupLeadChannel = "whatsapp" | "instagram" | "wazzup";

type WazzupDebounceItem = {
  /** Источник, под которым записана заявка. Нет у сообщений, поставленных в очередь до обновления. */
  leadSource?: WazzupLeadChannel;
  leadId?: string;
  agentUserId: string;
  chatId: string;
  chatType: WazzupChatType;
  channelId: string;
  displayName: string | null;
  contactPhone: string | null;
  contactUsername: string | null;
  avatarUri: string | null;
  messageId?: string;
  message: string;
  attachments?: ChatAttachmentPayload[];
};

async function upsertWazzupPlatformMeta(params: {
  conversationId?: string | null;
  externalUserId: string;
  platformUserId: string;
  displayName: string | null;
  meta: WazzupPlatformMeta;
}) {
  const data = {
    platformUserId: params.platformUserId,
    ...(params.displayName ? { displayName: params.displayName } : {}),
    platformMeta: params.meta,
  };

  if (params.conversationId) {
    await prisma.agentConversation.update({
      where: { id: params.conversationId },
      data,
    });
    return;
  }

  await prisma.agentConversation.updateMany({
    where: {
      channel: "wazzup",
      externalUserId: params.externalUserId,
    },
    data,
  });
}

async function flushWazzupBurst(items: WazzupDebounceItem[]): Promise<void> {
  if (!items.length) return;
  const first = items[0];
  return withOutboundSerial(`wazzup:${first.agentUserId}`, () =>
    flushWazzupBurstLocked(items)
  );
}

async function flushWazzupBurstLocked(items: WazzupDebounceItem[]): Promise<void> {
  const first = items[0];
  const last = items[items.length - 1];
  const message = items
    .map((i) => i.message.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);
  const attachments = items.flatMap((i) => i.attachments || []).slice(0, 20);
  if (!message && attachments.length === 0) return;

  const leadId = [...items].reverse().find((i) => i.leadId)?.leadId;
  const platformMeta: WazzupPlatformMeta = {
    chatType: last.chatType,
    channelId: last.channelId,
    avatarUri: last.avatarUri,
    ...(leadId ? { leadId } : {}),
  };

  const contactPhone =
    [...items].reverse().find((i) => i.contactPhone)?.contactPhone || null;
  const contactUsername =
    [...items].reverse().find((i) => i.contactUsername)?.contactUsername || null;

  const result = await callSalesConsultant({
    message: message || "[вложение]",
    userId: first.agentUserId,
    channel: "wazzup",
    platformUserId: last.chatId,
    displayName: last.displayName || undefined,
    contactPhone: contactPhone || undefined,
    contactUsername: contactUsername || undefined,
    leadId,
    attachments: attachments.length ? attachments : undefined,
  });

  try {
    await upsertWazzupPlatformMeta({
      conversationId: result.conversationId,
      externalUserId: first.agentUserId,
      platformUserId: last.chatId,
      displayName: last.displayName,
      meta: platformMeta,
    });
  } catch (error) {
    console.error("[wazzup webhook] platformMeta update failed", error);
  }

  if (!result.ok && result.handoff) {
    return;
  }
  if (result.ok && result.qualified) {
    await autoQualifyCrmDealByChannel({
      // Ищем заявку под тем же каналом, под которым её записали
      channel: last.leadSource ?? (await resolveLeadChannel(last.chatType, last.chatId)),
      platformUserId: last.chatId,
      leadId,
      phone: contactPhone || undefined,
      reason: result.qualificationReason,
    }).catch((err) =>
      console.error("[wazzup webhook] auto-qualify failed", err)
    );
  }
  if (result.ok && result.silent) {
    return;
  }

  if (await isExternalUserInHumanMode("wazzup", first.agentUserId)) {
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
  const sent = await sendWazzupTextMessage({
    channelId: platformMeta.channelId,
    chatType: platformMeta.chatType,
    chatId: last.chatId,
    text,
    crmMessageId: last.messageId ? `agent-reply:${last.messageId}` : undefined,
  });
  if (!sent.ok) {
    if (!sent.error.includes("repeatedCrmMessageId")) {
      console.error("[wazzup webhook] send failed", sent.error, {
        chatId: last.chatId,
        chatType: last.chatType,
      });
    }
    await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  } else {
    await confirmAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  }
}

/** Wazzup inbound messages (+ subscription test ping). */
export async function POST(request: Request) {
  return withDurableWebhook("wazzup", request, handleWazzupPost);
}

/**
 * Раньше чаты Instagram из Wazzup записывались как WhatsApp. Клиента, который уже есть в CRM, продолжаем вести
 * под прежним источником: иначе у него появились бы вторая заявка в CRM и второй лид в аналитике.
 */
async function resolveLeadChannel(chatType: string, chatId: string): Promise<WazzupLeadChannel> {
  if (chatType === "whatsapp" || chatType === "wapi") return "whatsapp";
  const known = await prisma.lead
    .findFirst({
      where: {
        workspaceId: DEFAULT_WORKSPACE_ID,
        channel: "whatsapp",
        platformUserId: chatId,
        status: { in: ["NEW", "CONTACTED", "QUALIFIED", "CONVERTED"] },
      },
      select: { id: true },
    })
    .catch(() => null);
  if (known) return "whatsapp";
  // Telegram и Viber: свой канал, чтобы следующие сообщения и квалификация нашли ту же заявку
  return chatType === "instagram" ? "instagram" : "wazzup";
}

/**
 * Заявка чата. Телефон Wazzup присылает не с каждым сообщением, поэтому найти её заново по телефону нельзя.
 * Память нужна, пока диалог ещё не записан в базу; после ответа клиенту номер заявки хранится в диалоге.
 */
const chatLeads = new Map<string, string>();
const MAX_CHAT_LEADS = 5000;

function rememberChatLead(agentUserId: string, leadId: string): void {
  chatLeads.delete(agentUserId);
  chatLeads.set(agentUserId, leadId);
  if (chatLeads.size > MAX_CHAT_LEADS) chatLeads.delete(chatLeads.keys().next().value!);
}

async function recallChatLead(agentUserId: string): Promise<{ leadId?: string; conversationId?: string }> {
  const conversation = await prisma.agentConversation
    .findUnique({
      where: { channel_externalUserId: { channel: "wazzup", externalUserId: agentUserId } },
      select: { id: true, platformMeta: true },
    })
    .catch(() => null);
  const saved = (conversation?.platformMeta as { leadId?: unknown } | null | undefined)?.leadId;
  return {
    leadId: chatLeads.get(agentUserId) ?? (typeof saved === "string" ? saved : undefined),
    conversationId: conversation?.id,
  };
}

async function handleWazzupPost(request: Request) {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // Required for PATCH /v3/webhooks subscription handshake.
  if (payload && typeof payload === "object" && (payload as { test?: unknown }).test === true) {
    return NextResponse.json({ ok: true });
  }

  if (!verifyWazzupWebhookSecret(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const settings = await getOrCreateAgentSettings();
  if (!settings.wazzupEnabled) {
    return NextResponse.json({ ok: true, ignored: true, reason: "wazzup_disabled" });
  }
  if (!areWazzupCredentialsConfigured()) {
    return NextResponse.json({ ok: true, ignored: true, reason: "wazzup_not_configured" });
  }

  const inbound = extractInboundWazzupMessages(payload);
  const cfg = getWazzupConfig();

  afterInbound(async () => {
    const coolTrafficTasks: Promise<unknown>[] = [];
    await Promise.allSettled(
      inbound.map((item) => runInboundMessage(async () => {
        if (!claimWazzupMessageId(item.messageId)) return;

        const isMetaWaIg =
          item.chatType === "whatsapp" ||
          item.chatType === "wapi" ||
          item.chatType === "instagram";
        const leadChannel = await resolveLeadChannel(item.chatType, item.chatId);
        const ctSource = leadChannel === "instagram" ? "instagram" : "whatsapp";
        const wzEventId = buildDeterministicWaIgEventId({
          source: ctSource,
          platformUserId: item.chatId,
          messageId: item.messageId,
          text: item.text,
          rawReferral: item.referral?.rawReferral,
        });
        const agentUserId = wazzupChatToAgentUserId(item.chatType, item.chatId);
        // Сообщения одного чата по очереди: одновременные создавали бы две заявки или две сделки
        const leadId = await withOutboundSerial(`wazzup-crm:${leadChannel}:${item.chatId}`, async () => {
          const known = await recallChatLead(agentUserId);
          const ingest = () => ingestCrmLeadEvent({
            leadId: known.leadId,
            conversationId: known.conversationId,
            eventId: wzEventId,
            source: isMetaWaIg ? ctSource : "web",
            channel: leadChannel,
            platformUserId: item.chatId,
            name: item.displayName || undefined,
            phone: item.contactPhone || undefined,
            username: item.contactUsername || undefined,
            adId: item.referral?.adId,
            campaignId: item.referral?.campaignId,
            ctwaClid: item.referral?.ctwaClid,
          });
          // Одна повторная попытка при сбое, безопасна по eventId
          const ingested = await ingest().catch(ingest).catch((err) => {
            console.error("[wazzup webhook] crm lead ingest failed", err);
            return null;
          });
          const chatLeadId = ingested?.leadId ?? known.leadId;
          if (chatLeadId) rememberChatLead(agentUserId, chatLeadId);
          return chatLeadId;
        });

        // Аналитика не должна задерживать ответ клиенту: при её сбое повторы идут до 30 секунд.
        // В cool-traffic-mvp отправляем только каналы Meta (whatsapp / wapi / instagram).
        if (isMetaWaIg) {
          coolTrafficTasks.push(sendEventToCoolTraffic({
            event_id: wzEventId,
            source: ctSource,
            event_type: "inbound_message",
            platform_user_id: item.chatId,
            phone: item.contactPhone || undefined,
            ad_id: item.referral?.adId,
            campaign_id: item.referral?.campaignId,
            ctwa_clid: item.referral?.ctwaClid,
            source_id: item.referral?.sourceId,
            timestamp: new Date().toISOString(),
            raw_referral: item.referral?.rawReferral,
          }).catch(() => {}));
        }

        const channelId = item.channelId || cfg.channelId;

        const audioAttachment =
          item.contentUri &&
          item.contentType &&
          item.contentType.startsWith("audio/")
            ? [
                {
                  name: "voice.mp3",
                  mimeType: item.contentType,
                  dataBase64: "AA==",
                  sourceRef: item.contentUri.slice(0, 2048),
                  source: "wazzup",
                },
              ]
            : undefined;

        enqueueInboundDebounce(
          `wazzup:${item.chatType}:${item.chatId}`,
          {
            leadSource: leadChannel,
            leadId,
            agentUserId,
            chatId: item.chatId,
            chatType: item.chatType,
            channelId,
            displayName: item.displayName,
            contactPhone: item.contactPhone,
            contactUsername: item.contactUsername,
            avatarUri: item.avatarUri,
            messageId: item.messageId,
            message: item.text,
            attachments: audioAttachment,
          } satisfies WazzupDebounceItem,
          (batch) => flushWazzupBurst(batch),
          normalizeInboundDebounceMs({
            idleMs: settings.inboundIdleMs,
            maxWaitMs: settings.inboundMaxWaitMs,
          })
        );
      }))
    );
    // Отдельной задачей: перезапуск сервера дождётся отправки, а учёт доставки сообщений её не ждёт
    after(async () => {
      await Promise.allSettled(coolTrafficTasks);
    });
  });

  return NextResponse.json({ ok: true });
}

registerInboundFlushHandler("wazzup", (items) => flushWazzupBurst(items as Parameters<typeof flushWazzupBurst>[0]));
