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
import {
  attachIgMidToLatestMessage,
  resolveInstagramReplyQuote,
} from "@/lib/instagram-reply";
import {
  areInstagramCredentialsConfigured,
  claimInstagramMessageMid,
  downloadInstagramAttachment,
  INSTAGRAM_SHARE_LINK_MIME,
  instagramShareLinkLabel,
  extractInboundInstagramComments,
  extractInboundInstagramMentions,
  extractInboundInstagramReferrals,
  extractInboundInstagramTexts,
  fetchInstagramSenderProfile,
  INSTAGRAM_REEL_REPLY,
  UNSUPPORTED_VIDEO_REPLY,
  instagramSenderToAgentUserId,
  looksLikeVoiceNote,
  MAX_IG_AUDIO_BYTES,
  sendInstagramAttachmentMessage,
  sendInstagramCommentReply,
  sendInstagramQuickReplyMessage,
  sendInstagramTextMessage,
  verifyInstagramSignature,
  verifyInstagramWebhookToken,
  voiceMimeForInbox,
} from "@/lib/instagram";
import {
  buildDeterministicWaIgEventId,
  sendEventToCoolTraffic,
} from "@/lib/cool-traffic-client";
import {
  getAiOfficeBridgeConfig,
  isCityDirectTrigger,
  sendResidentToAiOffice,
  sendStoryGiftToAiOffice,
  type AiOfficeStoryGiftData,
} from "@/lib/ai-office-client";

/** Формирует единый текст автоответа в Direct после выдачи подарка за Stories/упоминание. */
function buildStoryGiftDirectReply(
  giftData: AiOfficeStoryGiftData,
  publicCityUrl: string
): string | null {
  const res = giftData.resident;
  if (!res) return null;
  const passportUrl =
    giftData.passport_url || `${publicCityUrl}/?q=%23${res.passport_no}`;
  const giftText =
    giftData.gift_text ||
    "🎁 Спасибо за отметку в Stories! Твой подарок и Золотая корона уже ждут в maydi City.";
  const lines = [giftText];
  const vehicleType = giftData.vehicle_type || res.vehicle_type;
  if (vehicleType === "car") {
    lines.push(
      "🚗 В maydi City тебе подарили личную машину и Золотую корону — твой персонаж теперь будет иногда кататься на ней по городу!"
    );
  } else if (vehicleType === "scooter") {
    lines.push(
      "🛴 В maydi City тебе подарили электросамокат и Золотую корону — твой персонаж теперь будет иногда кататься на нём по городу!"
    );
  }
  if (giftData.gift_url) {
    lines.push(`Забрать подарок: ${giftData.gift_url}`);
  }
  lines.push(`Твой VIP-паспорт #${res.passport_no}: ${passportUrl}`);
  const refCode = res.referral_code || `MAYDI-${res.passport_no}`;
  lines.push(
    `Зови друзей с кодом ${refCode} — за 1 друга подарим питомца (🐱 кошку, 🐶 собаку или 🦜 попугая), за 3 — звезду на площади maydi Square!`
  );
  return lines.join("\n\n");
}
import { autoQualifyCrmDealByChannel, ingestCrmLeadEvent } from "@/lib/crm-service";

export const runtime = "nodejs";
// Debounce (≤30s) + agent (≤180s) + retries; keep after() alive for the full flush.
export const maxDuration = 300;

type IgDebounceItem = {
  senderId: string;
  agentUserId: string;
  displayName?: string;
  mid?: string;
  message: string;
  attachments: ChatAttachmentPayload[];
  replyTo?: ReplyToPayload;
  forcedReply?: string;
};

/** True when the burst has real user words (not only media placeholders / CDN urls). */
function hasSubstantialUserText(text: string): boolean {
  return Boolean(
    text
      .replace(
        /\[(фото|файл|видео|вложение|пост|reel|стикер|аудио|голосовое|пользователь отправил[^\]]*)[^\]]*\]/gi,
        ""
      )
      // Meta lookaside / CDN links must not count as a typed question.
      .replace(/https?:\/\/\S+/gi, " ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
  );
}

async function flushInstagramBurst(items: IgDebounceItem[]): Promise<void> {
  if (!items.length) return;
  return withOutboundSerial(`instagram:${items[0].senderId}`, () =>
    flushInstagramBurstLocked(items)
  );
}

async function flushInstagramBurstLocked(items: IgDebounceItem[]): Promise<void> {
  const first = items[0];
  const senderId = first.senderId;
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
  // If the burst also has real text / voice transcript, answer via LLM — don't
  // let a prior reel/video forced reply swallow the user's question.
  const forcedReply =
    forcedCandidate && !hasSubstantialUserText(message) ? forcedCandidate : undefined;

  if (!message && attachments.length === 0 && !forcedReply) return;

  const forcedFallback =
    forcedReply === INSTAGRAM_REEL_REPLY
      ? "[пользователь отправил Instagram Reel]"
      : forcedReply === UNSUPPORTED_VIDEO_REPLY
        ? "[видео]"
        : "[вложение]";

  const igUsername =
    displayName?.startsWith("@") ? displayName.slice(1) : undefined;

  const result = await callSalesConsultant({
    message: message || (forcedReply ? forcedFallback : "[вложение]"),
    userId: agentUserId,
    channel: "instagram",
    platformUserId: senderId,
    displayName,
    contactUsername: igUsername,
    attachments: attachments.length ? attachments : undefined,
    forcedReply,
    platformMessageId,
    replyTo,
  });
  if (result.ok && result.qualified) {
    await autoQualifyCrmDealByChannel({
      channel: "instagram",
      platformUserId: senderId,
      reason: result.qualificationReason,
    }).catch((err) =>
      console.error("[instagram webhook] auto-qualify failed", err)
    );
  }
  if (!result.ok && result.handoff) {
    return;
  }
  if (result.ok && result.silent) {
    return;
  }
  // Operator may have claimed the thread after agent returned 200.
  if (await isExternalUserInHumanMode("instagram", agentUserId)) {
    await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
    return;
  }
  const reply = result.ok
    ? result.reply
    : result.reply ||
      "AI-менеджер временно недоступен. Оставьте заявку — менеджер ответит лично.";

  const text = reply.trim();
  let delivered = false;

  if (text) {
    markOutboundSending();
    const sent = await sendInstagramTextMessage({
      recipientId: senderId,
      text,
      messagingType: "RESPONSE",
    });
    if (!sent.ok) {
      console.error("[instagram webhook] send failed", sent.error, { senderId });
    } else {
      delivered = true;
      if (sent.messageId && result.conversationId) {
        await attachIgMidToLatestMessage({
          conversationId: result.conversationId,
          role: "assistant",
          igMid: sent.messageId,
        }).catch((err) =>
          console.error("[instagram webhook] attach assistant mid failed", err)
        );
      }
    }
  }

  // Keyword file/PDF/image — Meta fetches a public HTTPS URL from our agent console.
  if (result.ok && result.keywordId && result.keywordFile) {
    // Re-check: operator may have taken over after the text send.
    if (await isExternalUserInHumanMode("instagram", agentUserId)) {
      if (!delivered) {
        await abandonAssistantDelivery(result.assistantMessageId);
      } else {
        await confirmAssistantDelivery(result.assistantMessageId);
      }
      return;
    }
    const publicBase = (process.env.AGENT_PUBLIC_URL || "").replace(/\/$/, "");
    if (!publicBase.startsWith("https://")) {
      console.error("[instagram webhook] AGENT_PUBLIC_URL must be https for keyword files");
    } else {
      const fileUrl = `${publicBase}/api/public/keyword-files/${encodeURIComponent(result.keywordId)}`;
      markOutboundSending();
      const media = await sendInstagramAttachmentMessage({
        recipientId: senderId,
        url: fileUrl,
        mimeType: result.keywordFile.mimeType,
        messagingType: "RESPONSE",
      });
      if (!media.ok) {
        console.error("[instagram webhook] keyword file send failed", media.error, {
          senderId,
          keywordId: result.keywordId,
          fileName: result.keywordFile.name,
        });
        // Fallback: at least tell the user the filename if text was empty.
        if (!text) {
          markOutboundSending();
          const fallback = await sendInstagramTextMessage({
            recipientId: senderId,
            text: `Файл: ${result.keywordFile.name}`,
            messagingType: "RESPONSE",
          });
          if (fallback.ok) delivered = true;
        }
      } else {
        delivered = true;
        if (media.messageId && result.conversationId) {
          await attachIgMidToLatestMessage({
            conversationId: result.conversationId,
            role: "assistant",
            igMid: media.messageId,
          }).catch(() => {});
        }
      }
    }
  }

  if (delivered) {
    await confirmAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  } else {
    await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  }
}

/** Meta webhook verification challenge. */
export async function GET(request: Request) {
  await hydrateMetaChannelCreds();
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  let verified = verifyInstagramWebhookToken(mode, token);
  if (!verified && mode === "subscribe" && token) {
    await hydrateMetaChannelCreds(true);
    verified = verifyInstagramWebhookToken(mode, token);
  }
  if (!verified || !challenge) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return new NextResponse(challenge, {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  });
}

async function handleInstagramComment(params: {
  commentId: string;
  senderId: string;
  username?: string;
  text: string;
  mediaId?: string;
  live?: boolean;
}): Promise<void> {
  const dedupeKey = `comment:${params.commentId}`;
  if (!claimInstagramMessageMid(dedupeKey)) return;

  // Неблокирующая отправка подходящих комментариев в отдельный сервис ai-office-service
  const aiOfficeTask = sendResidentToAiOffice({
    igUserId: params.senderId,
    username: params.username || params.senderId,
    text: params.text,
    source: "instagram_comment",
  }).catch(() => {});

  try {
    const agentUserId = instagramSenderToAgentUserId(params.senderId);
    const displayName = params.username
      ? `@${params.username.replace(/^@/, "")}`
      : undefined;
    const kind = params.live ? "live-комментарий" : "комментарий";
    const mediaHint = params.mediaId ? ` (media ${params.mediaId})` : "";
    const messageForAgent =
      `[${kind} Instagram${mediaHint}]: ${params.text}`.slice(0, 4000);

    // Always ingest into inbox (same as DM). Skip outbound only in human mode /
    // silent / handoff — so operators still see the comment.
    const result = await callSalesConsultant({
      message: messageForAgent,
      userId: agentUserId,
      channel: "instagram",
      platformUserId: params.senderId,
      displayName,
      contactUsername: params.username?.replace(/^@/, "") || undefined,
      platformMessageId: params.commentId,
    });
    if (!result.ok && result.handoff) return;
    if (result.ok && result.silent) return;
    if (await isExternalUserInHumanMode("instagram", agentUserId)) {
      await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
      return;
    }

    const reply = result.ok
      ? result.reply
      : result.reply ||
        "AI-менеджер временно недоступен. Напишите в Direct — менеджер ответит лично.";
    const text = reply.trim();
    if (!text) {
      await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
      return;
    }

    // Public reply under the comment (Comment Moderation). Keyword files are DM-only.
    let outbound = text;
    if (result.ok && result.keywordFile) {
      const publicBase = (process.env.AGENT_PUBLIC_URL || "").replace(/\/$/, "");
      if (result.keywordId && publicBase.startsWith("https://")) {
        const fileUrl = `${publicBase}/api/public/keyword-files/${encodeURIComponent(result.keywordId)}`;
        outbound = `${text}\n${fileUrl}`.trim().slice(0, 2200);
      } else if (result.keywordFile.name) {
        outbound = `${text}\nФайл: ${result.keywordFile.name}`.trim().slice(0, 2200);
      }
    }

    markOutboundSending();
    const sent = await sendInstagramCommentReply({
      commentId: params.commentId,
      text: outbound,
    });
    if (!sent.ok) {
      console.error("[instagram webhook] comment reply failed", sent.error, {
        commentId: params.commentId,
        senderId: params.senderId,
      });
      await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
      return;
    }
    await confirmAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  } finally {
    await aiOfficeTask;
  }
}

async function verifyInstagramPrePersist(
  rawBody: string,
  request: Request
): Promise<Response | null> {
  const settings = await getOrCreateAgentSettings();
  // При выключенном канале возвращаем 200 без раскрытия причины в публичном ответе.
  if (!settings.instagramEnabled || !areInstagramCredentialsConfigured()) {
    return NextResponse.json({ ok: true });
  }
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyInstagramSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }
  return null;
}

/** Inbound Instagram DMs + comments → sales consultant → reply. */
export async function POST(request: Request) {
  return withDurableWebhook("instagram", request, handleInstagramPost, {
    preVerify: verifyInstagramPrePersist,
  });
}

async function handleInstagramPost(request: Request) {
  const settings = await getOrCreateAgentSettings();
  if (!settings.instagramEnabled || !areInstagramCredentialsConfigured()) {
    return NextResponse.json({ ok: true });
  }

  const directEnabled = settings.instagramDirectEnabled !== false;
  const commentsEnabled = Boolean(settings.instagramCommentsEnabled);

  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyInstagramSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const inbound = directEnabled ? extractInboundInstagramTexts(payload) : [];
  const inboundReferrals = directEnabled ? extractInboundInstagramReferrals(payload) : [];
  const inboundMentions = directEnabled ? extractInboundInstagramMentions(payload) : [];
  const inboundComments = commentsEnabled
    ? extractInboundInstagramComments(payload)
    : [];

  afterInbound(async () => {
    const coolTrafficTasks: Promise<unknown>[] = [];
    for (const refEv of inboundReferrals) {
      const refTs = refEv.timestamp
        ? new Date(
            refEv.timestamp > 1e12 ? refEv.timestamp : refEv.timestamp * 1000
          ).toISOString()
        : new Date().toISOString();
      coolTrafficTasks.push(
        sendEventToCoolTraffic({
          event_id: buildDeterministicWaIgEventId({
            source: "instagram",
            kind: "ref",
            platformUserId: refEv.senderId,
            timestamp: refEv.timestamp,
            rawReferral: refEv.referral.rawReferral,
          }),
          source: "instagram",
          event_type: "inbound_message",
          platform_user_id: refEv.senderId,
          ad_id: refEv.referral.adId,
          campaign_id: refEv.referral.campaignId,
          ctwa_clid: refEv.referral.ctwaClid,
          source_id: refEv.referral.sourceId,
          timestamp: refTs,
          raw_referral: refEv.referral.rawReferral,
        }).catch(() => {})
      );
    }
    if (inboundMentions.length) {
      const mentionBridgeCfg = getAiOfficeBridgeConfig();
      if (mentionBridgeCfg.enabled && mentionBridgeCfg.dmBotEnabled) {
        await Promise.allSettled(
          inboundMentions.map((m) =>
            runInboundMessage(async () => {
              const dedupeKey = `mention:${m.mediaId || m.commentId || ""}:${m.senderId || m.username || ""}`;
              if (!claimInstagramMessageMid(dedupeKey)) return;
              if (!m.senderId && !m.username) return;
              const profile = m.senderId
                ? await fetchInstagramSenderProfile(m.senderId)
                : { displayName: null, profilePic: null, isFollower: null };
              const mentionUsername =
                m.username ||
                (profile.displayName?.startsWith("@")
                  ? profile.displayName.slice(1)
                  : profile.displayName) ||
                m.senderId ||
                "guest";
              const inHumanMode = m.senderId
                ? await isExternalUserInHumanMode(
                    "instagram",
                    instagramSenderToAgentUserId(m.senderId)
                  )
                : true;
              const giftRes = await sendStoryGiftToAiOffice({
                igUserId: m.senderId,
                username: mentionUsername,
                avatarUrl: profile.profilePic || undefined,
                isFollower: profile.isFollower === true,
              });
              if (giftRes.ok && giftRes.data && m.senderId && !inHumanMode) {
                const replyText = buildStoryGiftDirectReply(
                  giftRes.data,
                  mentionBridgeCfg.publicCityUrl
                );
                if (replyText) {
                  markOutboundSending();
                  await sendInstagramTextMessage({
                    recipientId: m.senderId,
                    text: replyText,
                    messagingType: "RESPONSE",
                  }).catch(() => {});
                }
              }
            })
          )
        );
      }
    }
    if (inboundComments.length) {
      await Promise.allSettled(
        inboundComments.map((c) =>
          runInboundMessage(() =>
            handleInstagramComment({
              commentId: c.commentId,
              senderId: c.senderId,
              username: c.username,
              text: c.text,
              mediaId: c.mediaId,
              live: c.live,
            })
          )
        )
      );
    }

    await Promise.allSettled(
      inbound.map((inboundMessage) =>
        runInboundMessage(async () => {
        const {
          senderId,
          text,
          mid,
          timestamp,
          attachments: rawAtts,
          hasReel,
          hasStoryMention,
          storyMentionUrl,
          hasUnsupportedVideo,
          replyTo,
          referral,
        } = inboundMessage;
        if (!claimInstagramMessageMid(mid)) {
          return;
        }

        const igTs = timestamp
          ? new Date(timestamp > 1e12 ? timestamp : timestamp * 1000).toISOString()
          : new Date().toISOString();
        const igEventId = buildDeterministicWaIgEventId({
          source: "instagram",
          platformUserId: senderId,
          messageId: mid,
          timestamp,
          text,
          rawReferral: referral?.rawReferral,
        });
        coolTrafficTasks.push(
          sendEventToCoolTraffic({
            event_id: igEventId,
            source: "instagram",
            event_type: "inbound_message",
            platform_user_id: senderId,
            ad_id: referral?.adId,
            campaign_id: referral?.campaignId,
            ctwa_clid: referral?.ctwaClid,
            source_id: referral?.sourceId,
            timestamp: igTs,
            raw_referral: referral?.rawReferral,
          }).catch(() => {})
        );

        const agentUserId = instagramSenderToAgentUserId(senderId);
        const profile = await fetchInstagramSenderProfile(senderId);
        const bridgeCfg = getAiOfficeBridgeConfig();
        const bridgeUsername = profile.displayName?.startsWith("@")
          ? profile.displayName.slice(1)
          : profile.displayName || senderId;

        // Механика №2: упоминание / репост в Stories → подарок и Золотая корона в maydi City
        if (hasStoryMention && bridgeCfg.enabled && bridgeCfg.dmBotEnabled) {
          const inHumanMode = await isExternalUserInHumanMode("instagram", agentUserId);
          const giftRes = await sendStoryGiftToAiOffice({
            igUserId: senderId,
            username: bridgeUsername,
            avatarUrl: profile.profilePic || undefined,
            storyUrl: storyMentionUrl,
            isFollower: profile.isFollower === true,
          });
          if (giftRes.ok && giftRes.data?.resident && !inHumanMode) {
            const replyText = buildStoryGiftDirectReply(
              giftRes.data,
              bridgeCfg.publicCityUrl
            );
            if (replyText) {
              markOutboundSending();
              await sendInstagramTextMessage({
                recipientId: senderId,
                text: replyText,
                messagingType: "RESPONSE",
              }).catch(() => {});
            }
          }
          return;
        }

        // Механика №1 + №3: Reels или триггер в Direct → проверка подписки → персонаж + код друга
        const isReelOnly =
          hasReel &&
          !hasSubstantialUserText(text) &&
          !rawAtts.some(
            (a) => a.type === "image" || a.type === "audio" || a.type === "file"
          );
        if (isCityDirectTrigger(text, isReelOnly, bridgeCfg)) {
          const inHumanMode = await isExternalUserInHumanMode("instagram", agentUserId);
          if (bridgeCfg.requireFollow && profile.isFollower === false) {
            if (!inHumanMode) {
              markOutboundSending();
              await sendInstagramQuickReplyMessage({
                recipientId: senderId,
                text: "Чтобы создать своего ИИ-персонажа в maydi City, сначала подпишись на наш аккаунт 👆\n\nКак подпишешься — нажми кнопку ниже или напиши «Я подписался»!",
                quickReplies: [
                  { title: "Я подписался ✅", payload: "MAYDI_CITY_CHECK_FOLLOW" },
                ],
                messagingType: "RESPONSE",
              }).catch(() => {});
            }
            return;
          }

          const cityRes = await sendResidentToAiOffice(
            {
              igUserId: senderId,
              username: bridgeUsername,
              text: isReelOnly ? "ГОРОД (Reels)" : text,
              source: "instagram_dm",
              avatarUrl: profile.profilePic || undefined,
              isFollower: profile.isFollower === true,
              forceConfirm: true,
            },
            { bypassTriggerCheck: true }
          );
          if (cityRes.ok && cityRes.data?.resident && !inHumanMode) {
            const res = cityRes.data.resident;
            const passportUrl =
              cityRes.data.passport_url ||
              `${bridgeCfg.publicCityUrl}/?q=%23${res.passport_no}`;
            const refCode =
              cityRes.data.referral_code ||
              res.referral_code ||
              `MAYDI-${res.passport_no}`;
            const lines = [
              `🎉 Ты в maydi City! Твой паспорт жителя #${res.passport_no}: ${passportUrl}`,
            ];
            if (cityRes.data.referrer_rewarded && cityRes.data.referrer_display_name) {
              const refPetLbl =
                cityRes.data.referrer_pet_type === "cat"
                  ? " (подарена 🐱 кошка!)"
                  : cityRes.data.referrer_pet_type === "dog"
                    ? " (подарена 🐶 собака!)"
                    : cityRes.data.referrer_pet_type === "parrot"
                      ? " (подарен 🦜 попугай!)"
                      : "";
              lines.push(
                `🤝 Бонус начислен твоему соседу ${cityRes.data.referrer_display_name}${refPetLbl}!`
              );
            }
            lines.push(
              "🎁 Хочешь подарок, машину/самокат и Золотую корону? Отметь наш аккаунт в своей Stories — бот всё выдаст автоматически!"
            );
            lines.push(
              `🐾 Твой код друга: ${refCode}. Перешли Reels другу — если он напишет «ГОРОД ${refCode}», ты получишь питомца в подарок (🐱 кошку, 🐶 собаку или 🦜 попугая), а за 3 друзей — звезду на площади maydi Square.`
            );
            markOutboundSending();
            await sendInstagramTextMessage({
              recipientId: senderId,
              text: lines.join("\n\n"),
              messagingType: "RESPONSE",
            }).catch(() => {});
            return;
          }
          if (!cityRes.ok) {
            console.error("[instagram webhook] city bridge failed", cityRes.error);
          }
        }

        if (text.trim()) {
          coolTrafficTasks.push(
            sendResidentToAiOffice({
              igUserId: senderId,
              username: bridgeUsername,
              text,
              source: "instagram_dm",
              avatarUrl: profile.profilePic || undefined,
              isFollower: profile.isFollower === true,
            }).catch(() => {})
          );
        }
        coolTrafficTasks.push(
          ingestCrmLeadEvent({
            eventId: igEventId,
            source: "instagram",
            platformUserId: senderId,
            name: profile.displayName || undefined,
            username: profile.displayName?.startsWith("@")
              ? profile.displayName.slice(1)
              : undefined,
            adId: referral?.adId,
            campaignId: referral?.campaignId,
            ctwaClid: referral?.ctwaClid,
          }).catch(() => {})
        );
        const replyQuote = await resolveInstagramReplyQuote({
          externalUserId: agentUserId,
          platformUserId: senderId,
          replyTo,
        });

        const voiceBits: string[] = [];
        const voiceAttachments: ChatAttachmentPayload[] = [];
        const otherDownloaded: ChatAttachmentPayload[] = [];
        const shareLinks: ChatAttachmentPayload[] = [];
        let foundUnsupportedVideo = hasUnsupportedVideo;

        for (const [index, att] of rawAtts.entries()) {
          // Reel / shared post / plain video — keep CDN url for inbox, skip LLM bytes.
          if (att.linkOnly && att.url) {
            const label = instagramShareLinkLabel(att.type);
            const name = (att.title || label).slice(0, 180);
            shareLinks.push({
              name,
              mimeType: INSTAGRAM_SHARE_LINK_MIME,
              dataBase64: "AA==",
              sourceRef: att.url.slice(0, 2048),
              source: "instagram",
            });
            if (att.type === "video") foundUnsupportedVideo = true;
            continue;
          }

          const preferLarge =
            att.type === "audio" || att.type === "video" || att.type === "file";
          const downloaded = await downloadInstagramAttachment({
            url: att.url,
            type: att.type,
            index,
            maxBytes: preferLarge ? MAX_IG_AUDIO_BYTES : undefined,
          });

          if (!downloaded) {
            if (att.type === "audio") voiceBits.push("[голосовое]");
            if (att.type === "video") foundUnsupportedVideo = true;
            // Fallback: keep CDN url for inbox (+ agent hydrate for images/files).
            if (att.url && att.type === "image") {
              otherDownloaded.push({
                name: instagramShareLinkLabel(att.type) || "photo.jpg",
                mimeType: "image/jpeg",
                dataBase64: "AA==",
                sourceRef: att.url.slice(0, 2048),
                source: "instagram",
              });
            } else if (att.url && att.type === "file") {
              const fileName = (att.title || "file").slice(0, 180);
              otherDownloaded.push({
                name: fileName,
                mimeType: fileName.toLowerCase().endsWith(".pdf")
                  ? "application/pdf"
                  : fileName.toLowerCase().endsWith(".md") ||
                      fileName.toLowerCase().endsWith(".markdown")
                    ? "text/markdown"
                    : fileName.toLowerCase().endsWith(".txt")
                      ? "text/plain"
                      : fileName.toLowerCase().endsWith(".csv")
                        ? "text/csv"
                        : fileName.toLowerCase().endsWith(".json")
                          ? "application/json"
                          : fileName.toLowerCase().endsWith(".docx")
                            ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                            : "application/octet-stream",
                dataBase64: "AA==",
                sourceRef: att.url.slice(0, 2048),
                source: "instagram",
              });
            } else if (att.url && att.type === "video") {
              shareLinks.push({
                name: instagramShareLinkLabel(att.type),
                mimeType: INSTAGRAM_SHARE_LINK_MIME,
                dataBase64: "AA==",
                sourceRef: att.url.slice(0, 2048),
                source: "instagram",
              });
            }
            continue;
          }

          if (looksLikeVoiceNote(downloaded.name, downloaded.mimeType, att.type)) {
            const inboxMime = voiceMimeForInbox(downloaded.name, downloaded.mimeType);
            voiceAttachments.push({
              name: downloaded.name || `voice-${index + 1}.mp4`,
              mimeType: inboxMime,
              dataBase64: "AA==",
              sourceRef: att.url.slice(0, 2048),
              source: "instagram",
            });
            const tr = await transcribeAudioForAgent({
              dataBase64: downloaded.dataBase64,
              filename: downloaded.name || "voice.mp4",
            });
            if (tr.ok) {
              voiceBits.push(`[голосовое]: ${tr.text}`);
            } else {
              console.error("[instagram webhook] voice transcribe failed", tr.error);
              voiceBits.push("[голосовое — не удалось распознать речь]");
            }
            continue;
          }

          // Plain video/file that is video — refuse LLM bytes, keep CDN for inbox.
          if (
            att.type === "video" ||
            downloaded.mimeType.startsWith("video/")
          ) {
            foundUnsupportedVideo = true;
            if (att.url) {
              shareLinks.push({
                name: downloaded.name || instagramShareLinkLabel(att.type),
                mimeType: INSTAGRAM_SHARE_LINK_MIME,
                dataBase64: "AA==",
                sourceRef: att.url.slice(0, 2048),
                source: "instagram",
              });
            }
            continue;
          }

          // Cap payload for agent normalize (5MB): oversized → stub + CDN hydrate.
          const approxBytes = Math.floor((downloaded.dataBase64.length * 3) / 4);
          const AGENT_MAX = 5 * 1024 * 1024;
          if (approxBytes > AGENT_MAX && att.url) {
            otherDownloaded.push({
              name: downloaded.name,
              mimeType: downloaded.mimeType,
              dataBase64: "AA==",
              sourceRef: att.url.slice(0, 2048),
              source: "instagram",
            });
            continue;
          }

          otherDownloaded.push({
            name: downloaded.name,
            mimeType: downloaded.mimeType,
            dataBase64: downloaded.dataBase64,
            sourceRef: downloaded.sourceRef,
            source: downloaded.source,
          });
        }

        // Strip leftover placeholders when we already handled voice.
        let cleanedText = text;
        if (voiceBits.length) {
          cleanedText = cleanedText
            .replace(/\[аудио\]/gi, "")
            .replace(/\[видео\]/gi, "")
            .replace(/\[файл\]/gi, "")
            .replace(/\s+/g, " ")
            .trim();
        }

        const messageParts = [cleanedText, ...voiceBits].filter(Boolean);
        let userMessage = messageParts.join("\n").trim();

        const hasUserText =
          hasSubstantialUserText(cleanedText) ||
          voiceBits.some((b) => b.startsWith("[голосовое]:"));

        // Caption + unsupported video: keep text for the agent, note the video.
        if (foundUnsupportedVideo && hasUserText && !/\[видео/i.test(userMessage)) {
          userMessage = `${userMessage}\n[видео — не могу просмотреть]`.trim();
        }

        const fallbackLabel =
          rawAtts.some((a) => a.type === "image")
            ? "[фото]"
            : voiceAttachments.length
              ? "[голосовое]"
              : foundUnsupportedVideo
                ? "[видео]"
                : hasReel
                  ? "[пользователь отправил Instagram Reel]"
                  : rawAtts.some((a) => a.type === "file")
                    ? "[файл]"
                    : rawAtts.length
                      ? "[вложение]"
                      : "";

        const messageForAgent =
          userMessage ||
          (otherDownloaded.length || voiceAttachments.length ? "" : fallbackLabel) ||
          (hasReel ? "[пользователь отправил Instagram Reel]" : "");

        const attachmentsPayload = [
          ...voiceAttachments,
          ...otherDownloaded,
          ...shareLinks,
        ].slice(0, 20);

        // Forced refusal only when there is no real text and no voice to answer.
        // Debounce (same as TG) so a follow-up text in the burst still gets an LLM reply.
        const canForceMediaRefusal =
          !hasUserText &&
          otherDownloaded.length === 0 &&
          voiceAttachments.length === 0 &&
          !voiceBits.some((b) => b.startsWith("[голосовое]:"));

        const item: IgDebounceItem = {
          senderId,
          agentUserId,
          displayName: profile.displayName || undefined,
          mid,
          message: messageForAgent,
          attachments: attachmentsPayload,
          replyTo: replyQuote || undefined,
          forcedReply: canForceMediaRefusal
            ? hasReel
              ? INSTAGRAM_REEL_REPLY
              : foundUnsupportedVideo
                ? UNSUPPORTED_VIDEO_REPLY
                : undefined
            : undefined,
        };

        enqueueInboundDebounce(
          `instagram:${senderId}`,
          item,
          (batch) => flushInstagramBurst(batch),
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

registerInboundFlushHandler("instagram", (items) => flushInstagramBurst(items as Parameters<typeof flushInstagramBurst>[0]));
