import crypto from "node:crypto";
import { after } from "next/server";
import {
  deliveryStorage,
  messageStorage,
  listJsonFiles,
  readDedup,
  readJson,
  releaseDurableEvent,
  removeFile,
  setDedupStatus,
  statePath,
  writeJsonAtomic,
  type DeliveryContext,
  type MessageContext,
} from "@/lib/inbound-store";
import { listQueueItems } from "@/lib/inbound-queue";

type DeliveryRecord = {
  id: string;
  channel: string;
  path: string;
  search: string;
  headers: Record<string, string>;
  body: string;
  receivedAt: number;
  attempts: number;
  state: "pending" | "uncertain";
  failed?: boolean;
};

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REPLAY_ATTEMPTS = 5;
const replayGlobal = globalThis as typeof globalThis & { __inboundReplayToken?: string };
const REPLAY_TOKEN = replayGlobal.__inboundReplayToken ?? crypto.randomBytes(24).toString("hex");
replayGlobal.__inboundReplayToken = REPLAY_TOKEN;

const FORWARDED_HEADERS = [
  "content-type",
  "x-hub-signature-256",
  "authorization",
];

function deliveryFile(id: string) {
  return statePath("deliveries", `${id}.json`);
}

function saveDelivery(record: DeliveryRecord) {
  writeJsonAtomic(deliveryFile(record.id), record);
}

function deleteDelivery(id: string) {
  removeFile(deliveryFile(id));
}

function deliveryHasQueuedItems(id: string): boolean {
  return listQueueItems().some((item) => item.deliveryId === id);
}

function finishDeliveryIfComplete(ctx: DeliveryContext) {
  const record = readJson<DeliveryRecord>(deliveryFile(ctx.deliveryId));
  if (ctx.failed) {
    if (record) {
      saveDelivery({ ...record, failed: true });
      scheduleDeliveryRetry(ctx.deliveryId);
    }
    return;
  }
  if (ctx.queued > 0 || deliveryHasQueuedItems(ctx.deliveryId)) return;
  deleteDelivery(ctx.deliveryId);
}

/**
 * Run one message of a webhook. If it fails before reaching the queue,
 * release its claim so the delivery can be retried.
 */
export async function runInboundMessage<T>(task: () => Promise<T>): Promise<T> {
  const delivery = deliveryStorage.getStore();
  if (!delivery) return task();
  const message: MessageContext = { channel: "", id: "", claimed: false, queued: false };
  return messageStorage.run(message, async () => {
    try {
      const result = await task();
      if (message.claimed && !message.queued) {
        setDedupStatus(message.channel, message.id, "done");
      }
      return result;
    } catch (error) {
      delivery.failed = true;
      if (message.claimed && !message.queued) {
        const current = readDedup(message.channel, message.id);
        if (current?.status === "sending") {
          // The reply may already have been sent. Do not retry it automatically.
          setDedupStatus(message.channel, message.id, "done");
        } else {
          releaseDurableEvent(message.channel, message.id);
        }
      }
      throw error;
    }
  });
}

/** Schedule background webhook work and keep the delivery until that work finishes. */
export function afterInbound(task: () => Promise<void>) {
  const ctx = deliveryStorage.getStore();
  if (!ctx) {
    after(task);
    return;
  }
  ctx.scheduled = true;
  after(() =>
    deliveryStorage.run(ctx, async () => {
      try {
        await task();
      } catch (error) {
        ctx.failed = true;
        console.error("[inbound-delivery] background processing failed", error);
      } finally {
        finishDeliveryIfComplete(ctx);
      }
    })
  );
}

async function readResponseFlags(response: Response): Promise<{ ignored: boolean }> {
  try {
    const data = (await response.clone().json()) as { ignored?: unknown };
    return { ignored: data?.ignored === true };
  } catch {
    return { ignored: false };
  }
}

export type DurableWebhookOptions = {
  /**
   * Проверка запроса (подпись X-Hub-Signature-256, статус канала) строго ДО записи на диск.
   * Если возвращает Response — запись на диск не выполняется и ответ отдаётся сразу.
   */
  preVerify?: (rawBody: string, request: Request) => Promise<Response | null> | Response | null;
};

/**
 * Persist an inbound webhook before acknowledging it, then process it.
 * Unfinished deliveries are replayed after a restart.
 */
export async function withDurableWebhook(
  channel: string,
  request: Request,
  handler: (request: Request) => Promise<Response>,
  options?: DurableWebhookOptions
): Promise<Response> {
  const replayId = request.headers.get("x-inbound-delivery");
  const replayToken = request.headers.get("x-inbound-replay-token");
  const replay = Boolean(replayId && replayToken === REPLAY_TOKEN);

  let body = "";
  try {
    body = await request.clone().text();
  } catch {
    body = "";
  }

  if (!replay && options?.preVerify) {
    const earlyResponse = await options.preVerify(body, request);
    if (earlyResponse) {
      return earlyResponse;
    }
  }

  const id = replay && replayId ? replayId : crypto.randomUUID();
  let persisted = false;
  if (Buffer.byteLength(body) <= MAX_BODY_BYTES) {
    const url = new URL(request.url);
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers[name] = value;
    }
    const existing = replay ? readJson<DeliveryRecord>(deliveryFile(id)) : null;
    try {
      saveDelivery({
        id,
        channel,
        path: url.pathname,
        search: url.search,
        headers,
        body,
        receivedAt: existing?.receivedAt ?? Date.now(),
        attempts: existing?.attempts ?? 0,
        state: "pending",
        failed: false,
      });
      persisted = true;
    } catch (error) {
      console.error("[inbound-delivery] could not persist webhook", error);
    }
  }

  const ctx: DeliveryContext = {
    deliveryId: id,
    replay,
    scheduled: false,
    failed: false,
    queued: 0,
  };

  const response = await deliveryStorage.run(ctx, () => handler(request));

  if (persisted) {
    if (!response.ok) {
      deleteDelivery(id);
    } else {
      const flags = await readResponseFlags(response);
      if (flags.ignored || !ctx.scheduled) {
        deleteDelivery(id);
      }
    }
  }
  return response;
}

/** Called when queued items of a delivery have finished. */
export function completeDeliveryItems(deliveryIds: Iterable<string | null>) {
  for (const id of new Set(deliveryIds)) {
    if (!id) continue;
    if (deliveryHasQueuedItems(id)) continue;
    const delivery = readJson<DeliveryRecord>(deliveryFile(id));
    if (delivery?.state === "uncertain" || delivery?.failed) continue;
    deleteDelivery(id);
  }
}

function localBaseUrl(): string {
  const port = process.env.PORT?.trim() || "3003";
  return `http://127.0.0.1:${port}`;
}

let recoveryStarted = false;

async function replayDelivery(record: DeliveryRecord): Promise<void> {
  if (record.attempts >= MAX_REPLAY_ATTEMPTS) {
    console.error("[inbound-delivery] delivery exceeded replay attempts", record.id, record.channel);
    writeJsonAtomic(statePath("uncertain", `delivery-${record.id}.json`), {
      ...record,
      state: "uncertain",
    });
    deleteDelivery(record.id);
    return;
  }
  saveDelivery({ ...record, attempts: record.attempts + 1, failed: false });
  const headers = new Headers(record.headers);
  headers.set("x-inbound-delivery", record.id);
  headers.set("x-inbound-replay-token", REPLAY_TOKEN);
  const response = await fetch(`${localBaseUrl()}${record.path}${record.search}`, {
    method: "POST",
    headers,
    body: record.body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    console.error("[inbound-delivery] replay rejected", record.channel, response.status);
  }
}

/** Restore unfinished webhook deliveries. Queue restoration runs separately. */
export async function recoverInboundDeliveries() {
  if (recoveryStarted) return;
  recoveryStarted = true;
  const records = listJsonFiles(statePath("deliveries"))
    .map((file) => readJson<DeliveryRecord>(file))
    .filter((record): record is DeliveryRecord => Boolean(record?.id))
    .sort((a, b) => a.receivedAt - b.receivedAt);

  for (const record of records) {
    if (record.state === "uncertain") continue;
    // Messages already in the durable queue are skipped by deduplication.
    try {
      await replayDelivery(record);
    } catch (error) {
      console.error("[inbound-delivery] replay failed", record.channel, error);
    }
  }
}

export function scheduleDeliveryRetry(deliveryId: string | null) {
  if (!deliveryId) return;
  const record = readJson<DeliveryRecord>(deliveryFile(deliveryId));
  if (!record) return;
  setTimeout(() => {
    void replayDelivery(record).catch((error) => {
      console.error("[inbound-delivery] retry failed", error);
    });
  }, 30_000).unref?.();
}
