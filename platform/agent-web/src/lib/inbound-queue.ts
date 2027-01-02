import crypto from "node:crypto";
import {
  deliveryStorage,
  messageStorage,
  listJsonFiles,
  queueStorage,
  readJson,
  removeFile,
  setDedupStatus,
  statePath,
  writeJsonAtomic,
} from "@/lib/inbound-store";

export type PersistedQueueItem = {
  id: string;
  key: string;
  channel: string;
  item: unknown;
  deliveryId: string | null;
  dedupId: string | null;
  idleMs: number;
  maxWaitMs: number;
  state: "queued" | "sending";
  createdAt: number;
  attempts: number;
};

type FlushHandler = (items: unknown[]) => void | Promise<void>;

const handlers = new Map<string, FlushHandler>();

export function registerInboundFlushHandler(channel: string, handler: FlushHandler) {
  handlers.set(channel, handler);
}

export function getInboundFlushHandler(channel: string): FlushHandler | undefined {
  return handlers.get(channel);
}

export function channelFromQueueKey(key: string): string {
  return key.split(":")[0] || "";
}

function dedupIdFromItem(channel: string, item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  const value =
    channel === "threads"
      ? record.replyId
      : channel === "wazzup"
        ? record.messageId
        : record.mid;
  return typeof value === "string" && value ? value : null;
}

function queueFile(id: string) {
  return statePath("queue", `${id}.json`);
}

export function persistQueueItem(params: {
  key: string;
  item: unknown;
  idleMs: number;
  maxWaitMs: number;
}): string | null {
  const channel = channelFromQueueKey(params.key);
  const delivery = deliveryStorage.getStore();
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString("hex")}`;
  const dedupId = dedupIdFromItem(channel, params.item);
  const record: PersistedQueueItem = {
    id,
    key: params.key,
    channel,
    item: params.item,
    deliveryId: delivery?.deliveryId ?? null,
    dedupId,
    idleMs: params.idleMs,
    maxWaitMs: params.maxWaitMs,
    state: "queued",
    createdAt: Date.now(),
    attempts: 0,
  };
  try {
    writeJsonAtomic(queueFile(id), record);
  } catch (error) {
    console.error("[inbound-queue] could not persist queued message", error);
    return null;
  }
  if (dedupId) {
    try {
      setDedupStatus(channel, dedupId, "queued");
    } catch (error) {
      console.error("[inbound-queue] could not update dedup state", error);
    }
  }
  if (delivery) {
    delivery.queued += 1;
    const message = messageStorage.getStore();
    if (message) message.queued = true;
  }
  return id;
}

export function readQueueItem(id: string): PersistedQueueItem | null {
  return readJson<PersistedQueueItem>(queueFile(id));
}

export function updateQueueItem(id: string, patch: Partial<PersistedQueueItem>) {
  const current = readQueueItem(id);
  if (!current) return;
  writeJsonAtomic(queueFile(id), { ...current, ...patch });
}

export function listQueueItems(): PersistedQueueItem[] {
  return listJsonFiles(statePath("queue"))
    .map((file) => readJson<PersistedQueueItem>(file))
    .filter((item): item is PersistedQueueItem => Boolean(item?.id && item.key));
}

export function deleteQueueItem(id: string) {
  removeFile(queueFile(id));
}

export function moveQueueItemToUncertain(id: string) {
  const item = readQueueItem(id);
  if (!item) return;
  writeJsonAtomic(statePath("uncertain", `${id}.json`), { ...item, uncertainAt: Date.now() });
  deleteQueueItem(id);
  if (item.dedupId) setDedupStatus(item.channel, item.dedupId, "done");
}

export function currentQueueContext() {
  return queueStorage.getStore();
}
