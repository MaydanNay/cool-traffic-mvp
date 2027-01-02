import { NextResponse } from "next/server";
import {
  afterInbound,
  runInboundMessage,
  withDurableWebhook,
} from "@/lib/inbound-delivery";
import { registerInboundFlushHandler } from "@/lib/inbound-queue";
import { markOutboundSending } from "@/lib/inbound-store";
import { callSalesConsultant } from "@/lib/agent-client";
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
import { hydrateMetaChannelCreds } from "@/lib/meta-channel-creds";
import { prisma } from "@/lib/prisma";
import {
  areThreadsCredentialsConfigured,
  claimThreadsEventId,
  extractInboundThreadsTexts,
  sendThreadsTextReply,
  threadsSenderToAgentUserId,
  verifyThreadsSignature,
  verifyThreadsWebhookToken,
} from "@/lib/threads";

export const runtime = "nodejs";
export const maxDuration = 300;

type ThreadsDebounceItem = {
  agentUserId: string;
  senderId: string;
  displayName?: string;
  replyId: string;
  rootPostId?: string | null;
  message: string;
};

async function flushThreadsBurst(items: ThreadsDebounceItem[]): Promise<void> {
  if (!items.length) return;
  const first = items[0];
  return withOutboundSerial(`threads:${first.agentUserId}`, () =>
    flushThreadsBurstLocked(items)
  );
}

async function flushThreadsBurstLocked(items: ThreadsDebounceItem[]): Promise<void> {
  const first = items[0];
  const last = items[items.length - 1];
  const message = items
    .map((i) => i.message.trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 4000);
  if (!message) return;

  const threadsUsername = last.displayName?.startsWith("@")
    ? last.displayName.slice(1)
    : last.displayName?.replace(/^@/, "") || undefined;

  const result = await callSalesConsultant({
    message,
    userId: first.agentUserId,
    channel: "threads",
    platformUserId: last.senderId,
    displayName: last.displayName || undefined,
    contactUsername: threadsUsername,
  });

  try {
    await prisma.agentConversation.updateMany({
      where: {
        channel: "threads",
        externalUserId: first.agentUserId,
      },
      data: {
        platformMeta: {
          lastReplyId: last.replyId,
          rootPostId: last.rootPostId,
        },
        platformUserId: last.senderId,
        ...(last.displayName ? { displayName: last.displayName } : {}),
      },
    });
  } catch (error) {
    console.error("[threads webhook] platformMeta update failed", error);
  }

  if (!result.ok && result.handoff) {
    return;
  }
  if (result.ok && result.silent) {
    return;
  }
  // Operator may have claimed the thread after agent returned 200.
  if (await isExternalUserInHumanMode("threads", first.agentUserId)) {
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
  const sent = await sendThreadsTextReply({
    replyToId: last.replyId,
    text,
  });
  if (!sent.ok) {
    console.error("[threads webhook] send failed", sent.error, {
      senderId: last.senderId,
    });
    await abandonAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  } else {
    await confirmAssistantDelivery(result.ok ? result.assistantMessageId : undefined);
  }
}

/** Meta webhook verification challenge. */
export async function GET(request: Request) {
  await hydrateMetaChannelCreds();
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  if (!verifyThreadsWebhookToken(mode, token) || !challenge) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  return new NextResponse(challenge, {
    status: 200,
    headers: { "Content-Type": "text/plain" },
  });
}

/** Inbound Threads replies/mentions → sales consultant → public reply. */
export async function POST(request: Request) {
  return withDurableWebhook("threads", request, handleThreadsPost);
}

async function handleThreadsPost(request: Request) {
  const settings = await getOrCreateAgentSettings();
  if (!settings.threadsEnabled) {
    return NextResponse.json({ ok: true, ignored: true, reason: "threads_disabled" });
  }
  await hydrateMetaChannelCreds(true);
  if (!areThreadsCredentialsConfigured()) {
    return NextResponse.json({ ok: true, ignored: true, reason: "threads_not_configured" });
  }

  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");
  if (!verifyThreadsSignature(rawBody, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const inbound = extractInboundThreadsTexts(payload);

  afterInbound(async () => {
    await Promise.allSettled(
      inbound.map((event) => runInboundMessage(async () => {
        if (!claimThreadsEventId(event.replyId)) return;

        const agentUserId = threadsSenderToAgentUserId(event.senderId);
        enqueueInboundDebounce(
          `threads:${event.senderId}`,
          {
            agentUserId,
            senderId: event.senderId,
            displayName: event.displayName || undefined,
            replyId: event.replyId,
            rootPostId: event.rootPostId,
            message: event.text,
          } satisfies ThreadsDebounceItem,
          (batch) => flushThreadsBurst(batch),
          normalizeInboundDebounceMs({
            idleMs: settings.inboundIdleMs,
            maxWaitMs: settings.inboundMaxWaitMs,
          })
        );
      }))
    );
  });

  return NextResponse.json({ ok: true });
}

registerInboundFlushHandler("threads", (items) => flushThreadsBurst(items as Parameters<typeof flushThreadsBurst>[0]));
