"use client";

import {
  FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Bot, Check, EllipsisVertical, ListFilter, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/agent/AgentDialog";

type ConversationMode = "AGENT" | "HUMAN";
type Channel = "telegram" | "instagram" | "whatsapp" | "wazzup" | "threads" | "test" | "amocrm";

type ConversationListItem = {
  id: string;
  channel: Channel;
  externalUserId: string;
  displayName: string | null;
  preview: string | null;
  mode: ConversationMode;
  humanUntil?: string | null;
  lastMessageAt: string;
  readOnly?: boolean;
  origin?: string | null;
  waitingMinutes?: number | null;
  amoLeadId?: number | null;
  lastEvalScore?: number | null;
  lastEvalFlags?: string[];
};

type DialogEvaluation = {
  id: string;
  date: string;
  totalScore: number;
  scores: Record<string, number> | null;
  flags: string[];
  summary: string;
  worstQuote?: string | null;
  status: string;
};

/** Handoff duration after operator reply. `null` = forever. Default 30s. */
type HandoffDurationSec = 30 | 60 | 300 | 900 | 1800 | 3600 | null;

const HANDOFF_OPTIONS: Array<{ value: HandoffDurationSec; label: string }> = [
  { value: 30, label: "30 сек" },
  { value: 60, label: "1 мин" },
  { value: 300, label: "5 мин" },
  { value: 900, label: "15 мин" },
  { value: 1800, label: "30 мин" },
  { value: 3600, label: "1 час" },
  { value: null, label: "Навсегда" },
];

const DEFAULT_HANDOFF_SEC: HandoffDurationSec = 30;
const SELECTED_CONV_KEY = "agent_console_selected_conversation";
const HANDOFF_SEC_KEY = "agent_console_handoff_sec";

function readStoredHandoffSec(): HandoffDurationSec {
  if (typeof window === "undefined") return DEFAULT_HANDOFF_SEC;
  try {
    const raw = window.localStorage.getItem(HANDOFF_SEC_KEY);
    if (raw === "forever" || raw === "null") return null;
    const n = Number(raw);
    if (HANDOFF_OPTIONS.some((o) => o.value === n)) return n as HandoffDurationSec;
  } catch {
    /* ignore */
  }
  return DEFAULT_HANDOFF_SEC;
}

function formatHandoffRemaining(untilIso: string | null | undefined): string | null {
  if (!untilIso) return null;
  const ms = new Date(untilIso).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "скоро AI-менеджер";
  const sec = Math.ceil(ms / 1000);
  if (sec < 60) return `${sec} с`;
  const min = Math.ceil(sec / 60);
  if (min < 60) return `${min} мин`;
  const hours = Math.ceil(min / 60);
  return `${hours} ч`;
}

/** Live mm:ss / h:mm:ss countdown for active handoff. */
function formatHandoffCountdown(untilIso: string | null | undefined): string | null {
  if (!untilIso) return null;
  const ms = new Date(untilIso).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Normalize API Date / ISO string into ISO for state. */
function asIsoOrNull(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  return null;
}

type InboxAttachment = {
  name: string;
  kind: "image" | "file";
  mimeType?: string;
  source?: string;
  sourceRef?: string;
};

function isAudioAttachment(att: InboxAttachment): boolean {
  const mime = (att.mimeType || "").toLowerCase();
  if (mime.startsWith("audio/") || mime === "application/ogg") return true;
  const name = att.name.toLowerCase();
  if (/\.(ogg|oga|opus|mp3|m4a|wav|webm)$/i.test(name)) return true;
  // Instagram voice notes: audioclip-*.mp4 (often typed as video/file).
  if (/audioclip|voice[_-]?note/i.test(name)) return true;
  return false;
}

function isInstagramCdnAssetUrl(ref: string): boolean {
  return /lookaside\.fbsbx\.com\/ig_messaging_cdn/i.test(ref);
}

/** Shared Reel / post / video — dedicated share mime; not image/file CDN stubs. */
function isInstagramShareLink(att: InboxAttachment): boolean {
  const ref = (att.sourceRef || "").trim();
  // CDN-ассеты сообщений должны идти через медиа-прокси (а не сырой ссылкой).
  if (isInstagramCdnAssetUrl(ref)) return false;
  const mime = (att.mimeType || "").toLowerCase();
  if (mime === "application/x-instagram-share") return true;
  // Any other mime (image/*, audio/*, docx, …) → media proxy, not raw CDN link.
  if (mime) return false;
  if (att.kind === "image") return false;
  if (!/^https?:\/\//i.test(ref)) return false;
  return /lookaside\.fbsbx\.com|cdninstagram\.com|fbcdn\.net|instagram\.com/i.test(ref);
}

function isImageAttachment(att: InboxAttachment, msgContent: string): boolean {
  if (isAudioAttachment(att)) return false;
  if (att.kind === "image") return true;
  if ((att.mimeType || "").toLowerCase().startsWith("image/")) return true;
  if (
    isInstagramCdnAssetUrl((att.sourceRef || "").trim()) &&
    msgContent.toLowerCase().includes("[фото]")
  ) {
    return true;
  }
  return false;
}

function DeletedPhotoBadge() {
  return (
    <div className="inline-flex max-w-full items-center gap-2 rounded-lg border border-current/15 bg-[var(--field)] px-3 py-2 text-xs text-[var(--text-1)] opacity-75">
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" className="shrink-0" aria-hidden>
        <rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
        <path d="M2.5 2.5l11 11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      </svg>
      <span>Фото было удалено на сервере</span>
    </div>
  );
}

function InboxImageAttachment({ src, alt }: { src: string; alt: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    return <DeletedPhotoBadge />;
  }
  return (
    <a
      href={src}
      target="_blank"
      rel="noreferrer"
      className="block max-w-full overflow-hidden rounded-lg"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        onError={() => setBroken(true)}
        className="max-h-56 max-w-full rounded-lg border border-current/15 object-cover"
      />
    </a>
  );
}

function CopyIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" aria-hidden>
      <rect x="7" y="7" width="10" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-7A1.5 1.5 0 0 0 3 5.5v7A1.5 1.5 0 0 0 4.5 14H7"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" aria-hidden>
      <path
        d="M4.5 10.5 8 14l7.5-8"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PinIcon({ className, filled }: { className?: string; filled?: boolean }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" aria-hidden>
      {filled ? (
        <path
          d="M10.8 2.4 17.6 9.2a1 1 0 0 1-.2 1.6l-2.5 1.2-1.2 4.2a.8.8 0 0 1-1.3.4L9.2 13.4 5.4 17.2a.7.7 0 0 1-1-.1l-.5-.5a.7.7 0 0 1-.1-1l3.8-3.8-3.2-3.2a.8.8 0 0 1 .4-1.3l4.2-1.2 1.2-2.5a1 1 0 0 1 1.6-.2Z"
          fill="currentColor"
        />
      ) : (
        <path
          d="M10.8 2.4 17.6 9.2a1 1 0 0 1-.2 1.6l-2.5 1.2-1.2 4.2a.8.8 0 0 1-1.3.4L9.2 13.4 5.4 17.2a.7.7 0 0 1-1-.1l-.5-.5a.7.7 0 0 1-.1-1l3.8-3.8-3.2-3.2a.8.8 0 0 1 .4-1.3l4.2-1.2 1.2-2.5a1 1 0 0 1 1.6-.2Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

type InboxReplyTo = {
  mid?: string;
  preview?: string;
  role?: string;
  story?: boolean;
};

type InboxMessage = {
  id: string;
  role: string;
  content: string;
  createdAt: string;
  sentAt?: string | null;
  textAvailable?: boolean;
  amoAuthorName?: string | null;
  authorType?: string | null;
  meta?: {
    attachments?: InboxAttachment[];
    pinned?: boolean;
    pinnedAt?: string;
    transcript?: string;
    replyTo?: InboxReplyTo;
    igMid?: string;
  } | null;
};

function parseReplyTo(meta: InboxMessage["meta"]): InboxReplyTo | null {
  const raw = meta?.replyTo;
  if (!raw || typeof raw !== "object") return null;
  const preview =
    typeof raw.preview === "string" && raw.preview.trim() ? raw.preview.trim() : "";
  if (!preview && !raw.story) return null;
  return {
    preview: preview || (raw.story ? "Stories" : ""),
    mid: typeof raw.mid === "string" ? raw.mid : undefined,
    role: typeof raw.role === "string" ? raw.role : undefined,
    story: raw.story === true,
  };
}

function isMessagePinned(meta: InboxMessage["meta"]): boolean {
  return Boolean(meta && typeof meta === "object" && meta.pinned === true);
}

function extractVoiceTranscript(content: string, meta: InboxMessage["meta"]): string | null {
  if (meta?.transcript?.trim()) return meta.transcript.trim();
  const m = content.match(/\[(?:голосовое|аудио)\]:\s*([\s\S]+)$/i);
  if (!m?.[1]) return null;
  const text = m[1].replace(/\n?\[Вложения:[^\]]*\]\s*$/u, "").trim();
  return text || null;
}

function stripVoiceTranscriptFromDisplay(content: string): string {
  return content
    .replace(/\[(?:голосовое|аудио)\]:\s*[\s\S]*$/i, "")
    .replace(/\[(?:голосовое|аудио)(?:\s*[—\-:].*)?\]/gi, "")
    .replace(/^Пользователь отправил вложение\(я\):[^\n]*/u, "")
    .replace(/\n?\[Вложения:[^\]]*\]\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function messagePlainText(content: string): string {
  return content
    .replace(/^Пользователь отправил вложение\(я\):[^\n]*/u, "")
    .replace(/\n?\[Вложения:[^\]]*\]\s*$/u, "")
    .trim();
}

function parseMessageAttachments(meta: unknown): InboxAttachment[] {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return [];
  const rec = meta as Record<string, unknown>;
  const raw = rec.attachments;
  const out: InboxAttachment[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const row = item as Record<string, unknown>;
      const name =
        typeof row.name === "string" && row.name.trim() ? row.name.trim() : "файл";
      const kind = row.kind === "image" ? "image" : "file";
      out.push({
        name,
        kind,
        mimeType: typeof row.mimeType === "string" ? row.mimeType : undefined,
        source: typeof row.source === "string" ? row.source : undefined,
        sourceRef: typeof row.sourceRef === "string" ? row.sourceRef : undefined,
      });
    }
  }
  // Legacy keyword replies stored fileName+keywordId without attachments[].
  if (
    out.length === 0 &&
    typeof rec.keywordId === "string" &&
    rec.keywordId.trim() &&
    typeof rec.fileName === "string" &&
    rec.fileName.trim()
  ) {
    out.push({
      name: rec.fileName.trim(),
      kind: "file",
      source: "keyword",
      sourceRef: rec.keywordId.trim(),
    });
  }
  return out;
}

function parseKeywordReply(meta: unknown): { keyword: string } | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const rec = meta as Record<string, unknown>;
  if (rec.model !== "keyword") return null;
  const keyword =
    typeof rec.keyword === "string" && rec.keyword.trim()
      ? rec.keyword.trim()
      : "ключ";
  return { keyword };
}

type ConversationDetail = ConversationListItem & {
  messages: InboxMessage[];
  hasMoreOlder?: boolean;
  amoLeadName?: string | null;
  amoPipelineName?: string | null;
  amoStatusName?: string | null;
  amoManagerName?: string | null;
  amoLeadUrl?: string | null;
  amoTimezone?: string | null;
  evaluations?: DialogEvaluation[];
};

type PendingAttachment = {
  id: string;
  name: string;
  mimeType: string;
  dataBase64: string;
  previewUrl?: string;
  kind: "image" | "file";
};

const MAX_ATTACHMENTS = 20;
const MAX_FILE_BYTES = 3.5 * 1024 * 1024;

const CHANNEL_LABEL: Record<Channel, string> = {
  telegram: "Telegram",
  instagram: "Instagram",
  whatsapp: "WhatsApp",
  wazzup: "Wazzup",
  threads: "Threads",
  test: "TEST",
  amocrm: "amoCRM",
};

const CHANNEL_ICON: Partial<Record<Channel, string>> = {
  telegram: "/channels/telegram.png",
  instagram: "/channels/instagram.png",
  whatsapp: "/channels/whatsapp.png",
  wazzup: "/channels/wazzup.svg",
  threads: "/channels/threads.svg",
};

const DEFAULT_AVATAR = "/channels/default-avatar.svg";

function ChannelBadge({
  channel,
  size = 16,
}: {
  channel: Channel;
  size?: number;
}) {
  const src = CHANNEL_ICON[channel];
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={CHANNEL_LABEL[channel]}
        width={size}
        height={size}
        className="shrink-0 object-contain"
        style={{ width: size, height: size }}
        draggable={false}
      />
    );
  }
  return (
    <span className="text-[10px] font-semibold tracking-wide text-[var(--tg-accent)]">
      {CHANNEL_LABEL[channel]}
    </span>
  );
}

function ConversationAvatar({
  conversationId,
  channel,
  size = 40,
  cacheKey,
}: {
  conversationId: string;
  channel: Channel;
  size?: number;
  /** Bust browser cache after profile/photo becomes available. */
  cacheKey?: string;
}) {
  const avatarUrl =
    channel === "test"
      ? DEFAULT_AVATAR
      : `/api/admin/conversations/${conversationId}/avatar${
          cacheKey ? `?v=${encodeURIComponent(cacheKey)}` : ""
        }`;
  const [src, setSrc] = useState(avatarUrl);

  useEffect(() => {
    setSrc(avatarUrl);
  }, [avatarUrl]);

  const badgeSize = Math.max(14, Math.round(size * 0.38));

  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        className="rounded-full object-cover bg-[var(--tg-input)]"
        style={{ width: size, height: size }}
        draggable={false}
        onError={() => {
          if (src !== DEFAULT_AVATAR) setSrc(DEFAULT_AVATAR);
        }}
      />
      {CHANNEL_ICON[channel] ? (
        <span className="absolute -right-0.5 -bottom-0.5 flex items-center justify-center rounded-full bg-[var(--tg-surface)] p-[1px] shadow-sm">
          <ChannelBadge channel={channel} size={badgeSize} />
        </span>
      ) : null}
    </div>
  );
}

function formatTime(iso: string, timeZone?: string | null) {
  try {
    return new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

function originLabel(origin: string | null | undefined): string | null {
  if (!origin) return null;
  const key = origin.toLowerCase();
  if (key.includes("whatsapp") || key === "waba") return "WhatsApp";
  if (key.includes("telegram")) return "Telegram";
  if (key.includes("instagram")) return "Instagram";
  return origin;
}

const ARCHIVE_WAITING_MINUTES = 7 * 24 * 60;

function formatWaitingDuration(minutes: number): string {
  if (minutes < 1) return "< 1 мин";
  const total = Math.round(minutes);
  if (total < 60) return `${total} мин`;
  if (total < 24 * 60) {
    const hours = Math.floor(total / 60);
    const rem = total % 60;
    if (hours < 6 && rem > 0) return `${hours} ч ${rem} мин`;
    return `${hours} ч`;
  }
  const days = Math.floor(total / (24 * 60));
  return `${days} дн.`;
}

type InboxModeFilter = "all" | "waiting" | "human" | "agent";
type InboxChannelFilter = "" | "instagram" | "whatsapp" | "telegram" | "wazzup" | "threads";

const MODE_FILTER_OPTIONS: Array<{ value: InboxModeFilter; label: string }> = [
  { value: "all", label: "Все диалоги" },
  { value: "waiting", label: "Неотвеченные" },
  { value: "human", label: "На операторе" },
  { value: "agent", label: "На AI-менеджере" },
];

const CHANNEL_FILTER_OPTIONS: Array<{ value: InboxChannelFilter; label: string }> = [
  { value: "", label: "Все каналы" },
  { value: "instagram", label: "Instagram" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "telegram", label: "Telegram" },
  { value: "wazzup", label: "Wazzup" },
];

/** canWrite: наблюдатель только читает диалоги, isAdmin: массовые действия и удаление. */
export default function AdminInbox({
  canWrite = true,
  isAdmin = false,
}: {
  canWrite?: boolean;
  isAdmin?: boolean;
}) {
  const [list, setList] = useState<ConversationListItem[]>([]);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "amocrm" | "other">("all");
  const [managerFilter, setManagerFilter] = useState("");
  const [waitingOnly, setWaitingOnly] = useState(false);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [inboxFilter, setInboxFilter] = useState<InboxModeFilter>("all");
  const [channelFilter, setChannelFilter] = useState<InboxChannelFilter>("");
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [bulkBusy, setBulkBusy] = useState<"ai" | "delete" | null>(null);
  const [bulkNotice, setBulkNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [evalOpen, setEvalOpen] = useState(false);
  const [reevalBusy, setReevalBusy] = useState(false);
  const [amoEnabled, setAmoEnabled] = useState(false);
  const [managers, setManagers] = useState<Array<{ amoUserId: number; name: string }>>([]);
  const [selectedId, setSelectedIdState] = useState<string | null>(null);
  const urlConversationAppliedRef = useRef(false);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [reply, setReply] = useState("");
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const [handoffSec, setHandoffSecState] = useState<HandoffDurationSec>(DEFAULT_HANDOFF_SEC);

  const setSelectedId = useCallback((id: string | null) => {
    setSelectedIdState(id);
    try {
      if (id) window.localStorage.setItem(SELECTED_CONV_KEY, id);
      else window.localStorage.removeItem(SELECTED_CONV_KEY);
    } catch {
      /* ignore */
    }
  }, []);

  const setHandoffSec = useCallback((value: HandoffDurationSec) => {
    setHandoffSecState(value);
    try {
      window.localStorage.setItem(
        HANDOFF_SEC_KEY,
        value === null ? "forever" : String(value)
      );
    } catch {
      /* ignore */
    }
  }, []);
  const [handoffTick, setHandoffTick] = useState(0);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [handoffMenuOpen, setHandoffMenuOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pinBusyId, setPinBusyId] = useState<string | null>(null);
  const [voiceOpenIds, setVoiceOpenIds] = useState<Record<string, boolean>>({});
  const [voiceBusyIds, setVoiceBusyIds] = useState<Record<string, boolean>>({});
  const [voiceErrors, setVoiceErrors] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);
  const handoffMenuRef = useRef<HTMLDivElement | null>(null);
  const filterMenuRef = useRef<HTMLDivElement | null>(null);
  const actionsMenuRef = useRef<HTMLDivElement | null>(null);

  const loadList = useCallback(async (q?: string) => {
    try {
      const params = new URLSearchParams();
      if (q?.trim()) params.set("q", q.trim());
      if (sourceFilter !== "all") params.set("source", sourceFilter);
      if (managerFilter) params.set("managerId", managerFilter);
      if (waitingOnly || inboxFilter === "waiting") params.set("waiting", "1");
      if (inboxFilter === "human") params.set("mode", "HUMAN");
      if (inboxFilter === "agent") params.set("mode", "AGENT");
      if (channelFilter) params.set("channel", channelFilter);
      if (problemsOnly) params.set("problems", "1");
      const qs = params.toString();
      const url = qs ? `/api/admin/conversations?${qs}` : "/api/admin/conversations";
      const res = await fetch(url, { credentials: "same-origin" });
      if (res.status === 401) {
        window.location.assign("/login");
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось загрузить");
      // Test-chat lives under Settings; inbox is for real channels only.
      const rows = ((data.conversations || []) as ConversationListItem[]).filter(
        (c) => c.channel !== "test"
      );
      setList(rows);
      // Приоритетно открываем диалог из URL (?conversationId=... или ?conversation=...),
      // иначе восстанавливаем последний открытый диалог из localStorage.
      try {
        const urlParams = new URLSearchParams(window.location.search);
        const fromUrl = urlParams.get("conversationId") || urlParams.get("conversation");
        if (fromUrl && !urlConversationAppliedRef.current && rows.some((c) => c.id === fromUrl)) {
          urlConversationAppliedRef.current = true;
          setSelectedIdState(fromUrl);
        } else {
          const saved = window.localStorage.getItem(SELECTED_CONV_KEY);
          if (saved && rows.some((c) => c.id === saved)) {
            setSelectedIdState((prev) => prev ?? saved);
          }
        }
      } catch {
        /* ignore */
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка загрузки");
    } finally {
      setLoadingList(false);
    }
  }, [sourceFilter, managerFilter, waitingOnly, problemsOnly, inboxFilter, channelFilter]);

  useEffect(() => {
    setHandoffSecState(readStoredHandoffSec());
  }, []);

  useEffect(() => {
    void fetch("/api/admin/amo/status", { credentials: "same-origin" })
      .then((res) => res.json())
      .then((data: { enabled?: boolean; managers?: Array<{ amoUserId: number; name: string }> }) => {
        setAmoEnabled(Boolean(data.enabled));
        setManagers(Array.isArray(data.managers) ? data.managers : []);
      })
      .catch(() => undefined);
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/conversations/${id}`, {
        credentials: "same-origin",
      });
      if (res.status === 401) {
        window.location.assign("/login");
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось открыть диалог");
      const incoming = data.conversation as ConversationDetail;
      setDetail((prev) => {
        if (!prev || prev.id !== incoming.id || prev.messages.length === 0) return incoming;
        const latestIds = new Set(incoming.messages.map((m) => m.id));
        const oldestLatest = incoming.messages[0];
        const older = prev.messages.filter((m) => {
          if (latestIds.has(m.id)) return false;
          if (!oldestLatest) return true;
          const a = new Date(m.sentAt || m.createdAt).getTime();
          const b = new Date(oldestLatest.sentAt || oldestLatest.createdAt).getTime();
          return a < b || (a === b && m.id < oldestLatest.id);
        });
        return {
          ...incoming,
          messages: [...older, ...incoming.messages],
          hasMoreOlder: older.length > 0 ? prev.hasMoreOlder : incoming.hasMoreOlder,
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка диалога");
      setDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const loadOlder = useCallback(async () => {
    if (!selectedId || !detail?.messages[0] || !detail.hasMoreOlder) return;
    const before = detail.messages[0].id;
    try {
      const res = await fetch(
        `/api/admin/conversations/${selectedId}?before=${encodeURIComponent(before)}`,
        { credentials: "same-origin" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось загрузить историю");
      const older = data.conversation as ConversationDetail;
      setDetail((prev) => {
        if (!prev || prev.id !== older.id) return prev;
        const seen = new Set(prev.messages.map((m) => m.id));
        const prepend = older.messages.filter((m) => !seen.has(m.id));
        return {
          ...prev,
          messages: [...prepend, ...prev.messages],
          hasMoreOlder: older.hasMoreOlder,
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка истории");
    }
  }, [detail, selectedId]);

  useEffect(() => {
    void loadList(query);
    const timer = window.setInterval(() => void loadList(query), 8000);
    return () => window.clearInterval(timer);
  }, [loadList, query]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    setComposerOpen(false);
    setReply("");
    setPending((prev) => {
      for (const item of prev) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    });
    setAttachMenuOpen(false);
    setHandoffMenuOpen(false);
  }, [selectedId]);

  async function addFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    const next: PendingAttachment[] = [];
    for (const file of Array.from(fileList)) {
      if (pending.length + next.length >= MAX_ATTACHMENTS) break;
      if (file.size > MAX_FILE_BYTES) {
        setError(`Файл «${file.name}» слишком большой (макс. 3.5 МБ)`);
        continue;
      }
      const mime = (file.type || "application/octet-stream").toLowerCase();
      const kind: "image" | "file" = mime.startsWith("image/") ? "image" : "file";
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = typeof reader.result === "string" ? reader.result : "";
          const comma = result.indexOf(",");
          resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
        reader.readAsDataURL(file);
      });
      next.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        mimeType: mime === "image/jpg" ? "image/jpeg" : mime,
        dataBase64,
        previewUrl: kind === "image" ? URL.createObjectURL(file) : undefined,
        kind,
      });
    }
    if (next.length) setPending((prev) => [...prev, ...next].slice(0, MAX_ATTACHMENTS));
  }

  useEffect(() => {
    if (!attachMenuOpen) return;
    function onDocClick(event: MouseEvent) {
      if (!attachMenuRef.current?.contains(event.target as Node)) {
        setAttachMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [attachMenuOpen]);

  useEffect(() => {
    if (!handoffMenuOpen) return;
    function onDocClick(event: MouseEvent) {
      if (!handoffMenuRef.current?.contains(event.target as Node)) {
        setHandoffMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [handoffMenuOpen]);

  useEffect(() => {
    if (!filterMenuOpen) return;
    function onDocClick(event: MouseEvent) {
      if (!filterMenuRef.current?.contains(event.target as Node)) {
        setFilterMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setFilterMenuOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [filterMenuOpen]);

  useEffect(() => {
    if (!actionsMenuOpen) return;
    function onDocClick(event: MouseEvent) {
      if (!actionsMenuRef.current?.contains(event.target as Node)) {
        setActionsMenuOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setActionsMenuOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [actionsMenuOpen]);

  async function handleEnableAllAi() {
    setActionsMenuOpen(false);
    setBulkBusy("ai");
    setBulkNotice(null);
    try {
      const res = await fetch("/api/admin/conversations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ action: "enable_all_ai" }),
      });
      const data = (await res.json().catch(() => ({}))) as { updated?: number; error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось включить AI");
      const updated = Number(data.updated ?? 0);
      setBulkNotice({
        tone: "ok",
        text: updated > 0 ? `AI включён в диалогах: ${updated}.` : "Все диалоги уже на AI-менеджере.",
      });
      await loadList(query);
      if (selectedId) await loadDetail(selectedId);
    } catch (err) {
      setBulkNotice({
        tone: "error",
        text: err instanceof Error ? err.message : "Не удалось включить AI",
      });
    } finally {
      setBulkBusy(null);
    }
  }

  async function handleDeleteAllConversations() {
    setConfirmDeleteAll(false);
    setBulkBusy("delete");
    setBulkNotice(null);
    try {
      const res = await fetch("/api/admin/conversations", {
        method: "DELETE",
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => ({}))) as { deleted?: number; error?: string };
      if (!res.ok) throw new Error(data.error || "Не удалось удалить диалоги");
      const deleted = Number(data.deleted ?? 0);
      setList([]);
      setSelectedId(null);
      setDetail(null);
      try {
        window.localStorage.removeItem(SELECTED_CONV_KEY);
      } catch {
        /* ignore */
      }
      setBulkNotice({
        tone: "ok",
        text: deleted > 0 ? `Удалено диалогов: ${deleted}.` : "Диалогов для удаления нет.",
      });
    } catch (err) {
      setBulkNotice({
        tone: "error",
        text: err instanceof Error ? err.message : "Не удалось удалить диалоги",
      });
    } finally {
      setBulkBusy(null);
    }
  }

  useEffect(() => {
    if (!selectedId) return;
    const timer = window.setInterval(() => void loadDetail(selectedId), 6000);
    return () => window.clearInterval(timer);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [detail?.messages?.length]);

  // Refresh countdown label while a timed HUMAN handoff is active.
  useEffect(() => {
    if (detail?.mode !== "HUMAN" || !detail.humanUntil) return;
    const timer = window.setInterval(() => setHandoffTick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [detail?.mode, detail?.humanUntil]);

  // When timer ends, reload so mode/expiry matches DB (not only next 6s poll).
  useEffect(() => {
    if (!selectedId || detail?.mode !== "HUMAN" || !detail.humanUntil) return;
    const ms = new Date(detail.humanUntil).getTime() - Date.now();
    if (!Number.isFinite(ms)) return;
    if (ms <= 0) {
      void loadDetail(selectedId);
      void loadList(query);
      return;
    }
    const timer = window.setTimeout(() => {
      void loadDetail(selectedId);
      void loadList(query);
    }, ms + 80);
    return () => window.clearTimeout(timer);
  }, [selectedId, detail?.mode, detail?.humanUntil, loadDetail, loadList, query]);

  const handoffRemaining = useMemo(
    () => formatHandoffRemaining(detail?.humanUntil),
    // handoffTick forces recompute every second
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detail?.humanUntil, handoffTick]
  );

  const handoffCountdown = useMemo(
    () => formatHandoffCountdown(detail?.humanUntil),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detail?.humanUntil, handoffTick]
  );

  const handoffActive =
    detail?.mode === "HUMAN" &&
    (detail.humanUntil == null ||
      new Date(detail.humanUntil).getTime() > Date.now());

  // Keep the reply field open for the whole mute window (not only until first send).
  const amoReadonly = detail?.channel === "amocrm" || detail?.readOnly === true;
  const showComposer = canWrite && !amoReadonly && (composerOpen || handoffActive);

  useEffect(() => {
    if (detail?.mode === "AGENT") {
      setComposerOpen(false);
    }
  }, [detail?.mode]);

  useEffect(() => {
    if (showComposer) {
      replyInputRef.current?.focus();
    }
  }, [showComposer, selectedId]);

  async function setMode(
    mode: ConversationMode,
    options?: { humanForSec?: HandoffDurationSec }
  ) {
    if (!selectedId) return;
    setError("");
    try {
      const body: { mode: ConversationMode; humanForSec?: number | null } = { mode };
      if (mode === "HUMAN" && options && "humanForSec" in options) {
        body.humanForSec = options.humanForSec ?? null;
      }
      const res = await fetch(`/api/admin/conversations/${selectedId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось сменить режим");
      const nextMode =
        data?.conversation?.mode === "AGENT" || data?.conversation?.mode === "HUMAN"
          ? (data.conversation.mode as ConversationMode)
          : mode;
      const nextUntil =
        nextMode === "HUMAN"
          ? asIsoOrNull(data?.conversation?.humanUntil) ??
            (options?.humanForSec
              ? new Date(Date.now() + options.humanForSec * 1000).toISOString()
              : null)
          : null;
      setDetail((prev) =>
        prev ? { ...prev, mode: nextMode, humanUntil: nextUntil } : prev
      );
      setList((prev) =>
        prev.map((c) =>
          c.id === selectedId ? { ...c, mode: nextMode, humanUntil: nextUntil } : c
        )
      );
      await loadDetail(selectedId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка режима");
    }
  }

  function closeComposer() {
    setComposerOpen(false);
    setReply("");
    setAttachMenuOpen(false);
    setHandoffMenuOpen(false);
    setPending((prev) => {
      for (const item of prev) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    });
  }

  async function openComposerAndMuteAi() {
    setComposerOpen(true);
    setHandoffMenuOpen(false);
    // Optimistic UI so the countdown starts before the PATCH round-trip.
    const optimisticUntil =
      handoffSec === null
        ? null
        : new Date(Date.now() + handoffSec * 1000).toISOString();
    setDetail((prev) =>
      prev ? { ...prev, mode: "HUMAN", humanUntil: optimisticUntil } : prev
    );
    setList((prev) =>
      prev.map((c) =>
        c.id === selectedId
          ? { ...c, mode: "HUMAN", humanUntil: optimisticUntil }
          : c
      )
    );
    await setMode("HUMAN", { humanForSec: handoffSec });
  }

  async function enableAgentAndClose() {
    closeComposer();
    await setMode("AGENT");
  }

  function handoffStatusText(): ReactNode {
    if (handoffActive && detail?.humanUntil) {
      return (
        <>
          AI-менеджер молчит, через{" "}
          <span className="font-mono font-semibold tabular-nums text-[var(--tg-accent)]">
            {handoffCountdown || "…"}
          </span>{" "}
          AI-менеджер включится
        </>
      );
    }
    if (handoffActive && !detail?.humanUntil) {
      return (
        <>
          AI-менеджер молчит ·{" "}
          <span className="font-semibold text-[var(--tg-accent)]">Навсегда</span>
        </>
      );
    }
    return (
      <>
        AI-менеджер молчит, через{" "}
        {handoffSec === null
          ? "Навсегда"
          : HANDOFF_OPTIONS.find((o) => o.value === handoffSec)?.label || `${handoffSec} с`}{" "}
        AI-менеджер включится
      </>
    );
  }

  async function copyMessage(msg: InboxMessage) {
    const text = messagePlainText(msg.content);
    if (!text) {
      setError("Нечего копировать");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(msg.id);
      window.setTimeout(() => {
        setCopiedId((id) => (id === msg.id ? null : id));
      }, 1500);
    } catch {
      setError("Не удалось скопировать");
    }
  }

  async function ensureVoiceTranscript(msg: InboxMessage, attachmentIndex: number) {
    const existing = extractVoiceTranscript(msg.content, msg.meta);
    if (existing) return existing;
    if (!selectedId || voiceBusyIds[msg.id]) return null;

    setVoiceBusyIds((prev) => ({ ...prev, [msg.id]: true }));
    setVoiceErrors((prev) => {
      const next = { ...prev };
      delete next[msg.id];
      return next;
    });
    try {
      const res = await fetch(
        `/api/admin/conversations/${selectedId}/messages/${msg.id}/transcribe`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ index: attachmentIndex }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        text?: string;
        error?: string;
      };
      if (!res.ok || !data.text?.trim()) {
        throw new Error(data.error || "Не удалось распознать речь");
      }
      const text = data.text.trim();
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          messages: prev.messages.map((m) => {
            if (m.id !== msg.id) return m;
            const withoutOld = stripVoiceTranscriptFromDisplay(m.content);
            const nextContent = withoutOld
              ? `${withoutOld}\n[голосовое]: ${text}`
              : `[голосовое]: ${text}`;
            return {
              ...m,
              content: nextContent,
              meta: { ...(m.meta || {}), transcript: text },
            };
          }),
        };
      });
      return text;
    } catch (err) {
      setVoiceErrors((prev) => ({
        ...prev,
        [msg.id]: err instanceof Error ? err.message : "Ошибка транскрибации",
      }));
      return null;
    } finally {
      setVoiceBusyIds((prev) => {
        const next = { ...prev };
        delete next[msg.id];
        return next;
      });
    }
  }

  async function toggleVoiceTranscript(msg: InboxMessage, attachmentIndex: number) {
    const willOpen = !voiceOpenIds[msg.id];
    setVoiceOpenIds((prev) => ({ ...prev, [msg.id]: willOpen }));
    if (willOpen) {
      await ensureVoiceTranscript(msg, attachmentIndex);
    }
  }

  async function togglePin(msg: InboxMessage) {
    if (!selectedId || pinBusyId) return;
    const nextPinned = !isMessagePinned(msg.meta);
    setPinBusyId(msg.id);
    setError("");
    try {
      const res = await fetch(
        `/api/admin/conversations/${selectedId}/messages/${msg.id}/pin`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ pinned: nextPinned }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось закрепить");
      setDetail((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          messages: prev.messages.map((m) => {
            if (m.id === msg.id) {
              return {
                ...m,
                meta: {
                  ...(m.meta || {}),
                  pinned: nextPinned || undefined,
                  pinnedAt: nextPinned ? new Date().toISOString() : undefined,
                },
              };
            }
            if (nextPinned && isMessagePinned(m.meta)) {
              const meta = { ...(m.meta || {}) };
              delete meta.pinned;
              delete meta.pinnedAt;
              return { ...m, meta };
            }
            return m;
          }),
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка закрепления");
    } finally {
      setPinBusyId(null);
    }
  }

  async function onSend(event: FormEvent) {
    event.preventDefault();
    if (!selectedId || !detail || sending) return;
    const text = reply.trim();
    if (!text && pending.length === 0) return;

    setSending(true);
    setError("");
    try {
      const res = await fetch(`/api/admin/conversations/${selectedId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          text,
          humanForSec: handoffSec,
          attachments: pending.map((p) => ({
            name: p.name,
            mimeType: p.mimeType,
            dataBase64: p.dataBase64,
            kind: p.kind,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Не удалось отправить");
      setReply("");
      // Stay in composer while AI is muted so the operator can keep typing.
      setPending((prev) => {
        for (const item of prev) {
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
        return [];
      });
      const nextUntil =
        asIsoOrNull(data.humanUntil) ??
        (handoffSec ? new Date(Date.now() + handoffSec * 1000).toISOString() : null);
      setDetail((prev) =>
        prev ? { ...prev, mode: "HUMAN", humanUntil: nextUntil } : prev
      );
      setList((prev) =>
        prev.map((c) =>
          c.id === selectedId ? { ...c, mode: "HUMAN", humanUntil: nextUntil } : c
        )
      );
      await loadDetail(selectedId);
      await loadList(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка отправки");
    } finally {
      setSending(false);
    }
  }

  const title =
    detail?.displayName ||
    (detail ? `${CHANNEL_LABEL[detail.channel]} · ${detail.externalUserId}` : "");

  // Нужна и во время загрузки, и при ошибке: на узком экране список диалогов скрыт
  const backButton = (
    <button
      type="button"
      onClick={() => setSelectedId(null)}
      aria-label="К списку диалогов"
      className="msales-back"
    >
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
        <path d="M12.5 4.5L7 10l5.5 5.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );

  const pinnedMessage = detail?.messages.find((m) => isMessagePinned(m.meta)) ?? null;
  const hasActiveFilter = inboxFilter !== "all" || channelFilter !== "";

  return (
    <div className="msales-split flex h-full min-h-0 flex-1 overflow-hidden" data-open={Boolean(selectedId)}>
      <aside className="msales-list flex h-full flex-col">
        <div className="msales-list__top shrink-0">
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLoadingList(true);
            }}
            placeholder="Поиск"
            aria-label="Поиск по диалогам"
            className="msales-field min-w-0 flex-1"
          />
          <div ref={filterMenuRef} className="msales-tool__wrap">
            <button
              type="button"
              className="msales-tool"
              data-active={hasActiveFilter ? "true" : undefined}
              aria-label="Фильтр диалогов"
              title="Фильтр диалогов"
              aria-haspopup="menu"
              aria-expanded={filterMenuOpen}
              onClick={() => {
                setActionsMenuOpen(false);
                setFilterMenuOpen((v) => !v);
              }}
            >
              <ListFilter size={17} aria-hidden="true" />
            </button>
            {filterMenuOpen ? (
              <div className="msales-menu msales-tool__menu" role="menu" aria-label="Фильтр диалогов">
                <p className="msales-menu__label">Показать</p>
                {MODE_FILTER_OPTIONS.map((opt) => {
                  const selected = inboxFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      aria-selected={selected}
                      onClick={() => {
                        setLoadingList(true);
                        setInboxFilter(opt.value);
                        setFilterMenuOpen(false);
                      }}
                    >
                      <span className="flex-1 text-left">{opt.label}</span>
                      {selected ? <Check size={14} aria-hidden="true" /> : null}
                    </button>
                  );
                })}
                <div className="msales-menu__sep" />
                <p className="msales-menu__label">Канал</p>
                {CHANNEL_FILTER_OPTIONS.map((opt) => {
                  const selected = channelFilter === opt.value;
                  return (
                    <button
                      key={opt.value || "all-channels"}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      aria-selected={selected}
                      onClick={() => {
                        setLoadingList(true);
                        setChannelFilter(opt.value);
                        setFilterMenuOpen(false);
                      }}
                    >
                      <span className="flex-1 text-left">{opt.label}</span>
                      {selected ? <Check size={14} aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
          {isAdmin ? (
            <div ref={actionsMenuRef} className="msales-tool__wrap">
              <button
                type="button"
                className="msales-tool"
                aria-label="Действия с диалогами"
                title="Действия"
                aria-haspopup="menu"
                aria-expanded={actionsMenuOpen}
                disabled={bulkBusy !== null}
                onClick={() => {
                  setFilterMenuOpen(false);
                  setActionsMenuOpen((v) => !v);
                }}
              >
                <EllipsisVertical size={17} aria-hidden="true" />
              </button>
              {actionsMenuOpen ? (
                <div className="msales-menu msales-tool__menu" role="menu" aria-label="Действия с диалогами">
                  <button
                    type="button"
                    role="menuitem"
                    disabled={bulkBusy !== null}
                    onClick={() => void handleEnableAllAi()}
                  >
                    <Bot size={15} aria-hidden="true" />
                    <span>Включить AI во всех диалогах</span>
                  </button>
                  <div className="msales-menu__sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="is-danger"
                    disabled={bulkBusy !== null}
                    onClick={() => {
                      setActionsMenuOpen(false);
                      setConfirmDeleteAll(true);
                    }}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    <span>Удалить все диалоги</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        {bulkNotice ? (
          <div className={`msales-list__notice ${bulkNotice.tone === "error" ? "is-error" : ""}`}>
            <span>{bulkNotice.text}</span>
            <button
              type="button"
              aria-label="Скрыть уведомление"
              onClick={() => setBulkNotice(null)}
            >
              ×
            </button>
          </div>
        ) : null}
        {amoEnabled ? (
          <div className="msales-list__filters shrink-0">
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as "all" | "amocrm" | "other")}
              className="msales-field"
            >
              <option value="all">Все источники</option>
              <option value="amocrm">amoCRM</option>
              <option value="other">Остальные каналы</option>
            </select>
            <select
              value={managerFilter}
              onChange={(e) => setManagerFilter(e.target.value)}
              className="msales-field"
            >
              <option value="">Все менеджеры</option>
              {managers.map((m) => (
                <option key={m.amoUserId} value={String(m.amoUserId)}>
                  {m.name}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-sm text-[var(--tg-hint)]">
              <input
                type="checkbox"
                checked={waitingOnly}
                onChange={(e) => setWaitingOnly(e.target.checked)}
              />
              Ждёт ответа
            </label>
            <label className="flex items-center gap-2 text-sm text-[var(--tg-hint)]">
              <input
                type="checkbox"
                checked={problemsOnly}
                onChange={(e) => setProblemsOnly(e.target.checked)}
              />
              Есть проблемы
            </label>
          </div>
        ) : null}
        <div className="msales-items min-h-0 flex-1 overflow-y-auto">
          {loadingList && list.length === 0 ? (
            <p className="px-3 py-4 text-sm text-[var(--tg-hint)]">Загрузка…</p>
          ) : list.length === 0 ? (
            hasActiveFilter ? (
              <div className="flex flex-col items-center gap-2 px-3 py-8 text-center text-sm text-[var(--tg-hint)]">
                <p>По выбранному фильтру диалогов нет.</p>
                <button
                  type="button"
                  onClick={() => {
                    setLoadingList(true);
                    setInboxFilter("all");
                    setChannelFilter("");
                  }}
                  className="text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  Сбросить фильтры
                </button>
              </div>
            ) : (
              <p className="px-3 py-8 text-center text-sm text-[var(--tg-hint)]">
                Пока нет диалогов из каналов.
                <br />
                Тест-чат — во вкладках «Настройки» и «AI-продавец».
              </p>
            )
          ) : (
            list.map((c) => {
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedId(c.id)}
                  aria-current={c.id === selectedId}
                  className="msales-item"
                >
                  <ConversationAvatar
                    conversationId={c.id}
                    channel={c.channel}
                    size={44}
                    cacheKey={c.lastMessageAt}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="msales-item__name">
                      <strong>{c.displayName || c.externalUserId}</strong>
                      <time dateTime={c.lastMessageAt}>{formatTime(c.lastMessageAt)}</time>
                    </div>
                    <div className="msales-item__meta">
                      {c.channel === "test" ? (
                        <span>TEST</span>
                      ) : null}
                      {c.channel === "amocrm" ? (
                        <span>
                          amoCRM
                          {originLabel(c.origin) ? ` · ${originLabel(c.origin)}` : ""}
                        </span>
                      ) : (
                        <span className={c.mode === "HUMAN" ? "is-warn" : undefined}>
                          {c.mode === "HUMAN" ? "Оператор" : "AI-менеджер"}
                        </span>
                      )}
                      {c.waitingMinutes != null ? (
                        <span className={c.waitingMinutes < ARCHIVE_WAITING_MINUTES ? "is-warn" : undefined}>
                          {c.waitingMinutes >= ARCHIVE_WAITING_MINUTES
                            ? `без ответа ${formatWaitingDuration(c.waitingMinutes)}`
                            : `ждёт ответа ${formatWaitingDuration(c.waitingMinutes)}`}
                        </span>
                      ) : null}
                      {c.lastEvalScore != null ? (
                        <span>оценка {c.lastEvalScore}/10</span>
                      ) : null}
                    </div>
                    <p className="msales-item__text">{c.preview || "—"}</p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <section className="msales-chat flex min-h-0 min-w-0 flex-1 flex-col">
        {!selectedId ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 text-sm text-[var(--tg-hint)]">
            <svg
              width="40"
              height="40"
              viewBox="0 0 40 40"
              fill="none"
              aria-hidden
              className="opacity-55"
            >
              <rect
                x="4"
                y="6"
                width="32"
                height="24"
                rx="4"
                stroke="currentColor"
                strokeWidth="1.75"
              />
              <path
                d="M12 14h16M12 20h10"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
              <path
                d="M16 30l4-4h4"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>Выберите диалог</span>
          </div>
        ) : loadingDetail && !detail ? (
          <div className="flex items-center gap-1 px-5 py-4 text-sm text-[var(--tg-hint)]">
            {backButton}
            <p>Загрузка переписки…</p>
          </div>
        ) : !detail ? (
          <div className="flex items-center gap-1 px-5 py-4 text-sm text-[var(--tg-danger)]">
            {backButton}
            <p>{error || "Диалог не найден"}</p>
          </div>
        ) : (
          <>
            <header className="msales-chat__head flex shrink-0 flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                {backButton}
                <ConversationAvatar
                  conversationId={detail.id}
                  channel={detail.channel}
                  size={44}
                  cacheKey={detail.lastMessageAt}
                />
                <div className="min-w-0">
                  <h2 className="truncate">{title}</h2>
                  <p className="mt-0.5 text-xs text-[var(--tg-hint)]">
                    {CHANNEL_LABEL[detail.channel]}
                    {detail.channel === "amocrm" && originLabel(detail.origin)
                      ? ` · ${originLabel(detail.origin)}`
                      : ` · ${detail.externalUserId}`}
                    {detail.channel !== "amocrm" && detail.mode === "HUMAN"
                      ? detail.humanUntil
                        ? ` · оператор · ещё ${handoffRemaining || "…"}`
                        : " · отвечает оператор"
                      : ""}
                  </p>
                  {detail.channel === "amocrm" ? (
                    <p className="mt-0.5 text-xs text-[var(--tg-hint)]">
                      {detail.amoLeadUrl ? (
                        <a
                          href={detail.amoLeadUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[var(--tg-accent)] underline-offset-2 hover:underline"
                        >
                          Открыть сделку в amoCRM
                        </a>
                      ) : null}
                      {detail.amoPipelineName ? ` · ${detail.amoPipelineName}` : ""}
                      {detail.amoStatusName ? ` / ${detail.amoStatusName}` : ""}
                      {detail.amoManagerName ? ` · ${detail.amoManagerName}` : ""}
                    </p>
                  ) : null}
                  {detail.channel === "amocrm" && detail.evaluations?.length ? (
                    <div className="mt-1 text-xs text-[var(--tg-hint)]">
                      <p>
                        Оценка: {detail.evaluations[0].totalScore}/10 · {detail.evaluations[0].summary}
                      </p>
                      <p>Дата оценки: {String(detail.evaluations[0].date).slice(0, 10)}</p>
                      <p>
                        Приветствие {detail.evaluations[0].scores?.greeting ?? "—"} · потребность{" "}
                        {detail.evaluations[0].scores?.needs ?? "—"} · суть{" "}
                        {detail.evaluations[0].scores?.substance ?? "—"} · шаг{" "}
                        {detail.evaluations[0].scores?.nextStep ?? "—"} · тон{" "}
                        {detail.evaluations[0].scores?.tone ?? "—"}
                      </p>
                      {detail.evaluations[0].flags?.length ? (
                        <p>Флаги: {detail.evaluations[0].flags.join(", ")}</p>
                      ) : null}
                      {detail.evaluations.length > 1 ? (
                        <button
                          type="button"
                          className="underline"
                          onClick={() => setEvalOpen((v) => !v)}
                        >
                          {evalOpen ? "Скрыть прошлые оценки" : "Прошлые оценки"}
                        </button>
                      ) : null}
                      {evalOpen
                        ? detail.evaluations.slice(1).map((item) => (
                            <p key={item.id}>
                              {String(item.date).slice(0, 10)}: {item.totalScore}/10 · {item.summary}
                            </p>
                          ))
                        : null}
                      {canWrite && (
                        <button
                          type="button"
                          disabled={reevalBusy}
                          className="mt-1 underline disabled:opacity-50"
                          onClick={() => {
                            const date = String(detail.evaluations?.[0]?.date || "").slice(0, 10);
                            if (!date) return;
                            setReevalBusy(true);
                            void fetch(`/api/admin/conversations/${detail.id}/reeval`, {
                              method: "POST",
                              credentials: "same-origin",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ date }),
                            })
                              .then(() => loadDetail(detail.id))
                              .finally(() => setReevalBusy(false));
                          }}
                        >
                          Переоценить
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
              {canWrite && !amoReadonly && detail.mode === "HUMAN" ? (
                <button
                  type="button"
                  onClick={() => void setMode("AGENT")}
                  className="mcat-btn mcat-btn--primary shrink-0"
                  title="Снова включить ответы AI-менеджера в этом диалоге"
                >
                  Включить AI-менеджера
                </button>
              ) : null}
            </header>

            {error && (
              <p className="shrink-0 border-b border-[var(--tg-danger)]/20 bg-[var(--tg-danger-bg)] px-4 py-2 text-xs text-[var(--tg-danger)]">
                {error}
              </p>
            )}

            {pinnedMessage ? (
              <div className="shrink-0 border-b border-[var(--tg-border)] bg-[var(--tg-surface)] px-5 py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[var(--tg-accent)]">
                      Закреплено
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-[var(--tg-text)]">
                      {messagePlainText(pinnedMessage.content) || "[вложение]"}
                    </p>
                  </div>
                  {canWrite && (
                    <button
                      type="button"
                      disabled={pinBusyId === pinnedMessage.id}
                      onClick={() => void togglePin(pinnedMessage)}
                      className="shrink-0 text-[11px] text-[var(--tg-hint)] underline-offset-2 hover:text-[var(--tg-text)] hover:underline disabled:opacity-50"
                    >
                      Открепить
                    </button>
                  )}
                </div>
              </div>
            ) : null}

            <div className="msales-thread min-h-0 flex-1 space-y-3 overflow-y-auto overflow-x-hidden">
              {detail.hasMoreOlder ? (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => void loadOlder()}
                    className="text-xs text-[var(--tg-accent)] underline-offset-2 hover:underline"
                  >
                    Показать более ранние
                  </button>
                </div>
              ) : null}
              {detail.messages.length === 0 && (
                <p className="py-10 text-center text-xs text-[var(--tg-hint)]">
                  Пока пусто. Дождитесь сообщения клиента или ответьте сами.
                </p>
              )}
              {detail.messages.map((msg) => {
                const isUser = msg.role === "user";
                const isOperator = msg.role === "operator";
                const pinned = isMessagePinned(msg.meta);
                const keywordReply =
                  msg.role === "assistant" ? parseKeywordReply(msg.meta) : null;
                const attachments = parseMessageAttachments(msg.meta);
                const hasVoiceAtt = attachments.some(isAudioAttachment);
                const hasImageAtt = attachments.some((att) =>
                  isImageAttachment(att, msg.content)
                );
                const voiceTranscript = extractVoiceTranscript(msg.content, msg.meta);
                const replyTo = parseReplyTo(msg.meta);
                const rawDisplayContent = hasVoiceAtt
                  ? stripVoiceTranscriptFromDisplay(msg.content)
                  : messagePlainText(msg.content);
                const trimmedDisplay = rawDisplayContent.trim().toLowerCase();
                const displayContent =
                  hasImageAtt &&
                  (trimmedDisplay === "[фото]" || trimmedDisplay === "[вложение]")
                    ? ""
                    : rawDisplayContent;
                const voiceOpen = Boolean(voiceOpenIds[msg.id]);
                const voiceBusy = Boolean(voiceBusyIds[msg.id]);
                const voiceError = voiceErrors[msg.id];
                const actionClass =
                  "text-[var(--tg-hint)] hover:text-[var(--tg-text)]";
                const playableSources = new Set([
                  "telegram",
                  "instagram",
                  "whatsapp",
                  "wazzup",
                  "keyword",
                ]);
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isUser ? "justify-start" : "justify-end"}`}
                  >
                    <div className={hasVoiceAtt ? "min-w-0 w-full max-w-[min(92%,440px)]" : "min-w-0 max-w-[min(85%,640px)]"}>
                      <div
                        className={`msales-msg ${
                          isUser
                            ? "msales-msg--client"
                            : isOperator
                              ? "msales-msg--operator"
                              : keywordReply
                                ? "msales-msg--ai msales-msg--key"
                                : "msales-msg--ai"
                        } ${pinned ? "msales-msg--pinned" : ""}`}
                      >
                        {(isOperator || msg.role === "assistant") && (
                          <p className="msales-msg__who">
                            {detail.channel === "amocrm"
                              ? msg.amoAuthorName || (msg.authorType === "BOT" ? "Salesbot" : "Менеджер")
                              : isOperator
                                ? "Оператор"
                                : keywordReply
                                  ? `Ключ · ${keywordReply.keyword}`
                                  : "AI-менеджер"}
                            {pinned ? " · закреплено" : ""}
                          </p>
                        )}
                        {isUser && pinned ? (
                          <p className="msales-msg__who">
                            Закреплено
                          </p>
                        ) : null}
                        {replyTo ? (
                          <div className="mb-1.5 border-l-2 border-current/35 pl-2 text-[11px] leading-snug opacity-80">
                            <p className="font-medium opacity-90">
                              {replyTo.story
                                ? "Ответ на Stories"
                                : replyTo.role === "assistant"
                                  ? "Ответ на сообщение AI-менеджера"
                                  : replyTo.role === "operator"
                                    ? "Ответ на сообщение оператора"
                                    : "Ответ на сообщение"}
                            </p>
                            <p className="mt-0.5 line-clamp-2 opacity-80">
                              {replyTo.preview || "…"}
                            </p>
                          </div>
                        ) : null}
                        {attachments.length > 0 ? (
                          <div className="mb-1 flex min-w-0 max-w-full flex-col gap-1.5">
                            {attachments.map((att, idx) => {
                              if (
                                (isInstagramShareLink(att) || att.source === "amocrm") &&
                                att.sourceRef
                              ) {
                                const href = att.sourceRef.trim();
                                const label = att.name?.trim() || "Открыть";
                                return (
                                  <a
                                    key={`${msg.id}-att-${idx}`}
                                    href={href}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="flex min-w-0 max-w-full flex-col gap-1 overflow-hidden border border-current/20 px-2.5 py-2 text-[12px] leading-snug underline-offset-2 opacity-90 hover:border-current/40 hover:underline"
                                    title={href}
                                  >
                                    <span className="min-w-0 whitespace-pre-line break-words [overflow-wrap:anywhere] font-medium">
                                      {label}
                                    </span>
                                    <span className="min-w-0 truncate text-[11px] opacity-65">
                                      {href.replace(/^https?:\/\//i, "")}
                                    </span>
                                  </a>
                                );
                              }
                              const mediaUrl =
                                att.sourceRef &&
                                att.source &&
                                playableSources.has(att.source) &&
                                detail
                                  ? `/api/admin/conversations/${detail.id}/messages/${msg.id}/media/${idx}`
                                  : null;
                              if (isAudioAttachment(att) && mediaUrl) {
                                return (
                                  <div
                                    key={`${msg.id}-att-${idx}`}
                                    className="flex w-full flex-col gap-1.5"
                                  >
                                    <audio
                                      controls
                                      preload="metadata"
                                      src={mediaUrl}
                                      className="h-10 w-full"
                                    >
                                      Голосовое
                                    </audio>
                                    {(canWrite || voiceTranscript) && (
                                      <button
                                        type="button"
                                        onClick={() => void toggleVoiceTranscript(msg, idx)}
                                        className="self-start text-[11px] underline-offset-2 opacity-80 hover:underline hover:opacity-100"
                                      >
                                        {voiceBusy
                                          ? "Распознаём…"
                                          : voiceOpen
                                            ? "Скрыть текст"
                                            : "Посмотреть текстом"}
                                      </button>
                                    )}
                                    {voiceOpen ? (
                                      <div className="w-full rounded-sm border border-current/15 bg-[var(--field)] px-2.5 py-2 text-[13px] leading-snug text-[var(--text-1)] whitespace-pre-wrap">
                                        {voiceBusy && !voiceTranscript
                                          ? "Распознаём речь…"
                                          : voiceTranscript ||
                                            voiceError ||
                                            "Транскрипт недоступен"}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              }
                              if (isImageAttachment(att, msg.content)) {
                                if (mediaUrl) {
                                  return (
                                    <InboxImageAttachment
                                      key={`${msg.id}-att-${idx}`}
                                      src={mediaUrl}
                                      alt={att.name || "Фото"}
                                    />
                                  );
                                }
                                return <DeletedPhotoBadge key={`${msg.id}-att-${idx}`} />;
                              }
                              if (mediaUrl) {
                                return (
                                  <a
                                    key={`${msg.id}-att-${idx}`}
                                    href={mediaUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex min-w-0 max-w-full items-center gap-1 break-words [overflow-wrap:anywhere] border border-current/20 px-2 py-1 text-[11px] underline-offset-2 hover:underline opacity-90"
                                  >
                                    {att.name || "файл"}
                                  </a>
                                );
                              }
                              return (
                                <span
                                  key={`${msg.id}-att-${idx}`}
                                  className="inline-flex min-w-0 max-w-full items-center gap-1 break-words [overflow-wrap:anywhere] border border-current/20 px-2 py-1 text-[11px] opacity-90"
                                >
                                  {att.kind === "image" ? "фото" : att.name}
                                </span>
                              );
                            })}
                          </div>
                        ) : null}
                        {msg.textAvailable === false ? (
                          <span className="opacity-75">текст недоступен</span>
                        ) : displayContent ? (
                          displayContent
                        ) : null}
                      </div>
                      <div
                        className={`mt-1 flex items-center gap-1.5 ${
                          isUser ? "justify-start" : "justify-end"
                        }`}
                      >
                        <p className="px-0.5 text-[10px] text-[var(--tg-hint)]">
                          {formatTime(msg.sentAt || msg.createdAt, detail.amoTimezone)}
                        </p>
                        <button
                          type="button"
                          title={copiedId === msg.id ? "Скопировано" : "Скопировать"}
                          aria-label={copiedId === msg.id ? "Скопировано" : "Скопировать"}
                          onClick={() => void copyMessage(msg)}
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${actionClass}`}
                        >
                          {copiedId === msg.id ? (
                            <CheckIcon className="h-3.5 w-3.5" />
                          ) : (
                            <CopyIcon className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {canWrite && (
                          <button
                            type="button"
                            title={pinned ? "Открепить" : "Закрепить"}
                            aria-label={pinned ? "Открепить" : "Закрепить"}
                            disabled={pinBusyId === msg.id}
                            onClick={() => void togglePin(msg)}
                            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors disabled:opacity-50 ${
                              pinned
                                ? "text-[var(--tg-accent)] hover:opacity-90"
                                : actionClass
                            }`}
                          >
                            <PinIcon className="h-3.5 w-3.5" filled={pinned} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>

            <div className="msales-foot shrink-0">
              {amoReadonly ? (
                <p className="text-sm text-[var(--tg-hint)]">
                  Диалог из amoCRM — только просмотр. Отвечайте клиенту в amoCRM
                </p>
              ) : !canWrite ? (
                <p className="text-sm text-[var(--tg-hint)]">У вас доступ только для просмотра</p>
              ) : !showComposer ? (
                <div className="flex items-stretch gap-2">
                  <button
                    type="button"
                    onClick={() => void openComposerAndMuteAi()}
                    className="mcat-btn mcat-btn--primary min-w-0 flex-1"
                  >
                    Ответить самому
                  </button>
                  <div ref={handoffMenuRef} className="relative flex shrink-0">
                    <button
                      type="button"
                      id="handoff-duration"
                      aria-haspopup="listbox"
                      aria-expanded={handoffMenuOpen}
                      aria-label="На сколько забрать диалог у AI"
                      title="На сколько AI-менеджер замолчит"
                      onClick={() => setHandoffMenuOpen((v) => !v)}
                      className="msales-field flex h-full items-center justify-between gap-2.5 whitespace-nowrap"
                    >
                      <span className="truncate">
                        {HANDOFF_OPTIONS.find((o) => o.value === handoffSec)?.label ||
                          "30 сек"}
                      </span>
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 12 12"
                        fill="none"
                        aria-hidden
                        className={`shrink-0 text-[var(--tg-hint)] transition-transform ${
                          handoffMenuOpen ? "rotate-180" : ""
                        }`}
                      >
                        <path
                          d="M2.5 4.25L6 7.75L9.5 4.25"
                          stroke="currentColor"
                          strokeWidth="1.4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                    {handoffMenuOpen && (
                      <div
                        role="listbox"
                        aria-labelledby="handoff-duration"
                        className="msales-menu absolute right-0 bottom-[calc(100%+6px)] z-20 min-w-full"
                      >
                        {HANDOFF_OPTIONS.map((opt) => {
                          const active = opt.value === handoffSec;
                          return (
                            <button
                              key={opt.label}
                              type="button"
                              role="option"
                              aria-selected={active}
                              onClick={() => {
                                setHandoffSec(opt.value);
                                setHandoffMenuOpen(false);
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={onSend} className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 text-xs text-[var(--tg-hint)]">{handoffStatusText()}</p>
                    <button
                      type="button"
                      onClick={() => void enableAgentAndClose()}
                      className="mcat-btn mcat-btn--quiet shrink-0"
                    >
                      Включить AI-менеджера
                    </button>
                  </div>
                  {pending.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {pending.map((item) => (
                        <div
                          key={item.id}
                          className="relative flex items-center gap-2 rounded-[10px] bg-[var(--tg-input)] py-1 pr-7 pl-1.5"
                        >
                          {item.kind === "image" && item.previewUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={item.previewUrl} alt="" className="h-9 w-9 object-cover" />
                          ) : (
                            <span className="flex h-9 w-9 items-center justify-center bg-[var(--tg-chat)] text-[10px] font-medium text-[var(--tg-hint)]">
                              FILE
                            </span>
                          )}
                          <span className="max-w-[120px] truncate text-[11px] text-[var(--tg-text)]">
                            {item.name}
                          </span>
                          <button
                            type="button"
                            title="Убрать"
                            aria-label={`Убрать ${item.name}`}
                            onClick={() =>
                              setPending((prev) => {
                                const target = prev.find((p) => p.id === item.id);
                                if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
                                return prev.filter((p) => p.id !== item.id);
                              })
                            }
                            className="absolute top-0.5 right-0.5 flex h-5 w-5 items-center justify-center text-[var(--tg-hint)] hover:text-[var(--tg-text)]"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-2">
                    <div className="msales-input flex min-w-0 flex-1 items-center">
                      <div ref={attachMenuRef} className="relative shrink-0">
                        <button
                          type="button"
                          title="Прикрепить"
                          aria-label="Прикрепить"
                          aria-expanded={attachMenuOpen}
                          disabled={sending || pending.length >= MAX_ATTACHMENTS}
                          onClick={() => setAttachMenuOpen((v) => !v)}
                          className="flex h-[42px] w-[42px] items-center justify-center text-[var(--tg-text)] transition-colors hover:bg-[var(--field)] disabled:opacity-45"
                        >
                          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden>
                            <path
                              d="M9 3.5v11M3.5 9h11"
                              stroke="currentColor"
                              strokeWidth="1.75"
                              strokeLinecap="round"
                            />
                          </svg>
                        </button>
                        {attachMenuOpen && (
                          <div className="msales-menu absolute bottom-[calc(100%+6px)] left-0 z-20 min-w-[148px]">
                            <button
                              type="button"
                              onClick={() => {
                                setAttachMenuOpen(false);
                                photoInputRef.current?.click();
                              }}
                            >
                              Фото
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAttachMenuOpen(false);
                                fileInputRef.current?.click();
                              }}
                            >
                              Файл
                            </button>
                          </div>
                        )}
                        <input
                          ref={photoInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/gif,image/webp"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            void addFiles(e.target.files);
                            e.target.value = "";
                          }}
                        />
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".pdf,.txt,.md,.csv,.json,application/pdf,text/plain"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            void addFiles(e.target.files);
                            e.target.value = "";
                          }}
                        />
                      </div>
                      <input
                        ref={replyInputRef}
                        type="text"
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                        placeholder="Ваш ответ клиенту"
                        aria-label="Ваш ответ клиенту"
                        disabled={sending}
                        className="min-w-0 flex-1 bg-transparent py-2.5 pr-3 text-sm outline-none disabled:opacity-60"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={sending || (!reply.trim() && pending.length === 0)}
                      title="Отправить"
                      aria-label="Отправить"
                      className="flex h-[42px] w-[42px] shrink-0 items-center justify-center bg-[var(--tg-button)] text-[var(--tg-button-text)] disabled:opacity-45"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                        <path d="M3.4 20.6 21 12 3.4 3.4l-.1 6.9L14 12 3.3 13.7z" />
                      </svg>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </>
        )}
      </section>
      {confirmDeleteAll ? (
        <ConfirmDialog
          title="Удалить все диалоги?"
          text="Все переписки этого рабочего пространства будут удалены без возможности восстановления. Сделки в CRM останутся."
          action={bulkBusy === "delete" ? "Удаляем…" : "Удалить все"}
          onCancel={() => setConfirmDeleteAll(false)}
          onConfirm={() => void handleDeleteAllConversations()}
        />
      ) : null}
    </div>
  );
}
