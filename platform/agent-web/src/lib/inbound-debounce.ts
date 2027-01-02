/**
 * Debounce for inbound chat bursts.
 * Queued items are also written to disk so a restart can restore them.
 * Works for a single long-lived Node process (docker next start / tsx bot).
 */

import {
  channelFromQueueKey,
  deleteQueueItem,
  getInboundFlushHandler,
  listQueueItems,
  moveQueueItemToUncertain,
  persistQueueItem,
  readQueueItem,
  registerInboundFlushHandler,
  updateQueueItem,
  type PersistedQueueItem,
} from "@/lib/inbound-queue";
import { completeDeliveryItems } from "@/lib/inbound-delivery";
import { queueStorage, setDedupStatus } from "@/lib/inbound-store";

export const INBOUND_DEBOUNCE_IDLE_MS = 12_000;
export const INBOUND_DEBOUNCE_MAX_WAIT_MS = 30_000;

export type InboundDebounceOptions = {
  idleMs?: number;
  maxWaitMs?: number;
};

/** Clamp idle/max-wait from AgentSettings (or fall back to defaults). */
export function normalizeInboundDebounceMs(input?: {
  idleMs?: number | null;
  maxWaitMs?: number | null;
}): { idleMs: number; maxWaitMs: number } {
  const rawIdle = Number(input?.idleMs);
  let idleMs = Number.isFinite(rawIdle) ? Math.round(rawIdle) : INBOUND_DEBOUNCE_IDLE_MS;
  idleMs = Math.min(120_000, Math.max(1_000, idleMs));

  const rawMax = Number(input?.maxWaitMs);
  let maxWaitMs = Number.isFinite(rawMax)
    ? Math.round(rawMax)
    : Math.max(INBOUND_DEBOUNCE_MAX_WAIT_MS, Math.round(idleMs * 2.5));
  maxWaitMs = Math.min(300_000, Math.max(idleMs, maxWaitMs));

  return { idleMs, maxWaitMs };
}

type Bucket<T> = {
  items: T[];
  persistedIds: (string | null)[];
  idleTimer: ReturnType<typeof setTimeout> | null;
  maxTimer: ReturnType<typeof setTimeout> | null;
  flushing: boolean;
  onFlush: (items: T[]) => void | Promise<void>;
  idleMs: number;
  maxWaitMs: number;
};

const buckets = new Map<string, Bucket<unknown>>();
const MAX_QUEUE_ATTEMPTS = 3;

async function flushBucket(key: string): Promise<void> {
  const bucket = buckets.get(key);
  if (!bucket || bucket.flushing) return;
  if (bucket.items.length === 0) {
    buckets.delete(key);
    return;
  }

  // Remove from map BEFORE await so messages arriving during LLM/send
  // open a fresh bucket instead of appending to a dead (flushing) one.
  bucket.flushing = true;
  if (bucket.idleTimer) clearTimeout(bucket.idleTimer);
  if (bucket.maxTimer) clearTimeout(bucket.maxTimer);
  bucket.idleTimer = null;
  bucket.maxTimer = null;

  const items = bucket.items.splice(0, bucket.items.length);
  const persistedIds = bucket.persistedIds.splice(0, bucket.persistedIds.length);
  const onFlush = bucket.onFlush;
  buckets.delete(key);

  const ids = persistedIds.filter((id): id is string => Boolean(id));
  const records = ids
    .map((id) => readQueueItem(id))
    .filter((item): item is PersistedQueueItem => Boolean(item));
  const queueContext = { ids, sending: false };

  try {
    await queueStorage.run(queueContext, () => onFlush(items));
    finishQueueItems(records, ids);
  } catch (error) {
    console.error("[inbound-debounce] flush failed", key, error);
    if (queueContext.sending) {
      // The reply may already have reached the customer. Keep it for review
      // instead of sending it again automatically.
      for (const record of records) {
        moveQueueItemToUncertain(record.id);
      }
      completeDeliveryItems(records.map((record) => record.deliveryId));
      return;
    }
    retryQueueItems(key, items, persistedIds, records, bucket);
  }
}

function finishQueueItems(records: PersistedQueueItem[], ids: string[]) {
  for (const record of records) {
    if (record.dedupId) setDedupStatus(record.channel, record.dedupId, "done");
  }
  for (const id of ids) deleteQueueItem(id);
  completeDeliveryItems(records.map((record) => record.deliveryId));
}

function retryQueueItems(
  key: string,
  items: unknown[],
  persistedIds: (string | null)[],
  records: PersistedQueueItem[],
  previous: Bucket<unknown>
) {
  const attempts = Math.max(0, ...records.map((record) => record.attempts)) + 1;
  if (attempts >= MAX_QUEUE_ATTEMPTS) {
    console.error("[inbound-debounce] queued messages exceeded retry attempts", key);
    for (const record of records) moveQueueItemToUncertain(record.id);
    completeDeliveryItems(records.map((record) => record.deliveryId));
    return;
  }
  for (const record of records) {
    updateQueueItem(record.id, { attempts, state: "queued" });
  }

  const delay = 5_000 * attempts;
  setTimeout(() => {
    const channel = channelFromQueueKey(key);
    const handler =
      (previous.onFlush as (items: unknown[]) => void | Promise<void>) ||
      getInboundFlushHandler(channel);
    if (!handler) return;
    for (let index = 0; index < items.length; index++) {
      enqueueExisting(key, items[index], persistedIds[index] ?? null, handler, {
        idleMs: previous.idleMs,
        maxWaitMs: previous.maxWaitMs,
      });
    }
  }, delay).unref?.();
}

function enqueueExisting<T>(
  key: string,
  item: T,
  persistedId: string | null,
  onFlush: (items: T[]) => void | Promise<void>,
  options: { idleMs: number; maxWaitMs: number }
) {
  const channel = channelFromQueueKey(key);
  registerInboundFlushHandler(channel, onFlush as FlushHandler);

  let bucket = buckets.get(key) as Bucket<T> | undefined;
  if (!bucket) {
    bucket = {
      items: [],
      persistedIds: [],
      idleTimer: null,
      maxTimer: null,
      flushing: false,
      onFlush,
      idleMs: options.idleMs,
      maxWaitMs: options.maxWaitMs,
    };
    buckets.set(key, bucket as Bucket<unknown>);
  } else {
    bucket.onFlush = onFlush;
  }

  bucket.items.push(item);
  bucket.persistedIds.push(persistedId);

  if (bucket.idleTimer) clearTimeout(bucket.idleTimer);
  bucket.idleTimer = setTimeout(() => {
    void flushBucket(key);
  }, options.idleMs);

  if (!bucket.maxTimer) {
    bucket.maxTimer = setTimeout(() => {
      void flushBucket(key);
    }, options.maxWaitMs);
  }
}

type FlushHandler = (items: unknown[]) => void | Promise<void>;

/**
 * Queue an inbound item. Idle timer resets on each push; maxWait starts with the first item.
 */
export function enqueueInboundDebounce<T>(
  key: string,
  item: T,
  onFlush: (items: T[]) => void | Promise<void>,
  options?: InboundDebounceOptions
): void {
  const idleMs = options?.idleMs ?? INBOUND_DEBOUNCE_IDLE_MS;
  const maxWaitMs = options?.maxWaitMs ?? INBOUND_DEBOUNCE_MAX_WAIT_MS;
  const persistedId = persistQueueItem({ key, item, idleMs, maxWaitMs });
  enqueueExisting(key, item, persistedId, onFlush, { idleMs, maxWaitMs });
}

/** Force flush now (e.g. after enqueueing a must-answer item). */
export function flushInboundDebounceNow(key: string): Promise<void> {
  return flushBucket(key);
}

/** Put messages saved before a restart back into the debounce queue. */
export function restoreInboundQueue() {
  const saved = listQueueItems().sort((a, b) => a.createdAt - b.createdAt);
  for (const record of saved) {
    if (record.state === "sending") {
      console.error(
        "[inbound-debounce] message was interrupted during sending; kept for review",
        record.id,
        record.channel
      );
      moveQueueItemToUncertain(record.id);
      continue;
    }
    const handler = getInboundFlushHandler(record.channel);
    if (!handler) {
      console.error("[inbound-debounce] no handler for restored message", record.channel);
      continue;
    }
    enqueueExisting(record.key, record.item, record.id, handler, {
      idleMs: record.idleMs,
      maxWaitMs: record.maxWaitMs,
    });
  }
}

/**
 * Serialize async work per key (agent call → channel send → confirm/abandon).
 * Prevents a second burst from calling the LLM before the prior reply is confirmed.
 * Keep in sync with crm/src/lib/inbound-debounce.ts.
 */
const outboundTails = new Map<string, Promise<unknown>>();

export async function withOutboundSerial<T>(
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const prev = outboundTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const next = prev.then(() => gate);
  outboundTails.set(key, next);

  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (outboundTails.get(key) === next) {
      outboundTails.delete(key);
    }
  }
}
