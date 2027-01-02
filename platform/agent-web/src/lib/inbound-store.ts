import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Durable state for inbound webhooks.
 * Files live on the mounted project directory, so they survive a restart.
 * No database schema is changed.
 */

export type DedupStatus = "processing" | "queued" | "sending" | "done";

export type DeliveryContext = {
  deliveryId: string;
  replay: boolean;
  scheduled: boolean;
  failed: boolean;
  queued: number;
};

export type MessageContext = {
  channel: string;
  id: string;
  claimed: boolean;
  queued: boolean;
};

export type QueueContext = {
  ids: string[];
  sending: boolean;
};

export const deliveryStorage = new AsyncLocalStorage<DeliveryContext>();
export const messageStorage = new AsyncLocalStorage<MessageContext>();
export const queueStorage = new AsyncLocalStorage<QueueContext>();

/** Identifies this process so claims left by a previous process can be recognized. */
const instanceGlobal = globalThis as typeof globalThis & { __inboundProcessInstance?: string };
export const PROCESS_INSTANCE =
  instanceGlobal.__inboundProcessInstance ?? `${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
instanceGlobal.__inboundProcessInstance = PROCESS_INSTANCE;

const DONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function inboundStateDir(): string {
  return process.env.INBOUND_STATE_DIR?.trim() || path.join(process.cwd(), ".data", "inbound");
}

export function statePath(...parts: string[]): string {
  return path.join(inboundStateDir(), ...parts);
}

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function writeJsonAtomic(file: string, value: unknown) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function removeFile(file: string) {
  try {
    fs.unlinkSync(file);
  } catch {
    // Already gone.
  }
}

export function listJsonFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function hashKey(channel: string, id: string): string {
  return crypto.createHash("sha256").update(`${channel}\0${id}`).digest("hex");
}

export function dedupFile(channel: string, id: string): string {
  return statePath("dedup", `${hashKey(channel, id)}.json`);
}

type DedupRecord = {
  channel: string;
  id: string;
  status: DedupStatus;
  deliveryId: string | null;
  instance: string;
  updatedAt: number;
};

export function readDedup(channel: string, id: string): DedupRecord | null {
  return readJson<DedupRecord>(dedupFile(channel, id));
}

/**
 * Claim a webhook message id once.
 * A replay of the same unfinished delivery may reclaim its own processing claim.
 * Returns true when the caller should process the message.
 */
export function claimDurableEvent(channel: string, id: string | undefined | null): boolean {
  if (!id) return true;
  const file = dedupFile(channel, id);
  const delivery = deliveryStorage.getStore();
  const now = Date.now();
  const record: DedupRecord = {
    channel,
    id,
    status: "processing",
    deliveryId: delivery?.deliveryId ?? null,
    instance: PROCESS_INSTANCE,
    updatedAt: now,
  };

  try {
    ensureDir(path.dirname(file));
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(record));
    } finally {
      fs.closeSync(fd);
    }
    rememberClaim(channel, id);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST") {
      console.error("[inbound-store] dedup write failed", error);
      // Keep processing if the disk cannot store the claim.
      rememberClaim(channel, id);
      return true;
    }
  }

  const existing = readJson<DedupRecord>(file);
  if (!existing) {
    writeJsonAtomic(file, record);
    rememberClaim(channel, id);
    return true;
  }

  if (existing.status === "done" && now - existing.updatedAt > DONE_TTL_MS) {
    writeJsonAtomic(file, record);
    rememberClaim(channel, id);
    return true;
  }

  if (
    delivery?.replay &&
    existing.status === "processing" &&
    existing.deliveryId &&
    existing.deliveryId === delivery.deliveryId
  ) {
    writeJsonAtomic(file, record);
    rememberClaim(channel, id);
    return true;
  }

  // A processing claim from a process that is no longer running was interrupted
  // before the message reached the durable queue.
  // A reply that was already being sent is not repeated automatically.
  if (existing.status === "sending") return false;

  if (existing.status === "processing" && existing.instance !== PROCESS_INSTANCE) {
    writeJsonAtomic(file, record);
    rememberClaim(channel, id);
    return true;
  }

  return false;
}

function rememberClaim(channel: string, id: string) {
  const message = messageStorage.getStore();
  if (message) {
    message.channel = channel;
    message.id = id;
    message.claimed = true;
  }
}

export function setDedupStatus(channel: string, id: string, status: DedupStatus) {
  const file = dedupFile(channel, id);
  const existing = readJson<DedupRecord>(file);
  writeJsonAtomic(file, {
    channel,
    id,
    status,
    deliveryId: existing?.deliveryId ?? deliveryStorage.getStore()?.deliveryId ?? null,
    instance: PROCESS_INSTANCE,
    updatedAt: Date.now(),
  } satisfies DedupRecord);
}

export function releaseDurableEvent(channel: string, id: string) {
  const existing = readDedup(channel, id);
  if (existing && existing.status === "done") return;
  removeFile(dedupFile(channel, id));
}

export function pruneDoneDedup(now = Date.now()) {
  for (const file of listJsonFiles(statePath("dedup"))) {
    const record = readJson<DedupRecord>(file);
    if (!record || (record.status === "done" && now - record.updatedAt > DONE_TTL_MS)) {
      removeFile(file);
    }
  }
}

/** Mark the current queue batch as having started an outbound send. */
export function markOutboundSending() {
  const queue = queueStorage.getStore();
  if (queue) {
    if (queue.sending) return;
    queue.sending = true;
    for (const id of queue.ids) {
      const file = statePath("queue", `${id}.json`);
      const item = readJson<Record<string, unknown>>(file);
      if (item) writeJsonAtomic(file, { ...item, state: "sending" });
    }
    return;
  }

  // Comment replies are sent outside the debounce queue.
  const message = messageStorage.getStore();
  if (message?.claimed && message.id) {
    setDedupStatus(message.channel, message.id, "sending");
  }
}
