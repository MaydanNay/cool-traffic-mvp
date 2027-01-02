"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { ChevronDown, FileText, Paperclip, Plus, Send, X } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import { errorText, NO_CONNECTION } from "@/lib/admin-request";
import { getLlmModelLabel } from "@/lib/llm-models";

type PendingAttachment = {
  id: string;
  name: string;
  mimeType: string;
  dataBase64: string;
  previewUrl?: string;
  kind: "image" | "file";
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  suggestApply?: boolean;
  qualified?: boolean;
  qualificationReason?: string;
  attachments?: { name: string; kind: "image" | "file"; previewUrl?: string }[];
};

const STORAGE_KEY = "crm_consultant_test_user_id";
const MAX_ATTACHMENTS = 20;
/** Ответ authorizeAdminFromRequest без входа */
const NEED_LOGIN = "Требуется вход";
const MAX_FILE_BYTES = 3.5 * 1024 * 1024;

const IMAGE_ACCEPT = "image/jpeg,image/png,image/gif,image/webp";
const FILE_ACCEPT =
  ".pdf,.txt,.md,.csv,.json,application/pdf,text/plain,text/markdown,text/csv,application/json";

function newTestUserId(): string {
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-15);
  return `9${suffix}`;
}

function loadTestUserId(): string {
  try {
    const existing = localStorage.getItem(STORAGE_KEY);
    if (existing && /^\d{1,20}$/.test(existing)) return existing;
  } catch {
    // ignore
  }
  const created = newTestUserId();
  try {
    localStorage.setItem(STORAGE_KEY, created);
  } catch {
    // ignore
  }
  return created;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
    reader.readAsDataURL(file);
  });
}

function classifyFile(file: File): "image" | "file" | null {
  const mime = (file.type || "").toLowerCase();
  const name = file.name.toLowerCase();
  if (
    mime.startsWith("image/") ||
    name.endsWith(".jpg") ||
    name.endsWith(".jpeg") ||
    name.endsWith(".png") ||
    name.endsWith(".gif") ||
    name.endsWith(".webp")
  ) {
    return "image";
  }
  if (
    mime === "application/pdf" ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    name.endsWith(".pdf") ||
    name.endsWith(".txt") ||
    name.endsWith(".md") ||
    name.endsWith(".csv") ||
    name.endsWith(".json")
  ) {
    return "file";
  }
  return null;
}

function guessMime(file: File, kind: "image" | "file"): string {
  if (file.type) return file.type.toLowerCase() === "image/jpg" ? "image/jpeg" : file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".gif")) return "image/gif";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".json")) return "application/json";
  if (name.endsWith(".csv")) return "text/csv";
  if (name.endsWith(".md")) return "text/markdown";
  if (kind === "image") return "image/jpeg";
  return "text/plain";
}

type Props = {
  onCollapse?: () => void;
};

export default function AdminConsultantChat({ onCollapse }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [userId, setUserId] = useState("");
  const [activeModel, setActiveModel] = useState("");
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  /** Растёт с каждым новым чатом: ответ из прошлого чата не попадёт в новый */
  const threadRef = useRef(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setUserId(loadTestUserId());
  }, []);

  useEffect(() => {
    const list = listRef.current;
    list?.scrollTo({ top: list.scrollHeight, behavior: "smooth" });
  }, [messages, sending]);

  useEffect(() => {
    return () => {
      for (const item of pending) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on unmount
  }, []);

  function resetThread() {
    const nextId = newTestUserId();
    threadRef.current += 1;
    setSending(false);
    setInput("");
    setActiveModel("");
    try {
      localStorage.setItem(STORAGE_KEY, nextId);
    } catch {
      // ignore
    }
    setUserId(nextId);
    setMessages((prev) => {
      for (const msg of prev) {
        for (const att of msg.attachments || []) {
          if (att.previewUrl) URL.revokeObjectURL(att.previewUrl);
        }
      }
      return [];
    });
    setError("");
    setPending((prev) => {
      for (const item of prev) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return [];
    });
  }

  async function addFiles(fileList: File[]) {
    if (!fileList.length) return;
    setError("");
    const remaining = MAX_ATTACHMENTS - pending.length;
    if (remaining <= 0) {
      setError(`Максимум ${MAX_ATTACHMENTS} вложений`);
      return;
    }

    const files = fileList.slice(0, remaining);
    const next: PendingAttachment[] = [];

    for (const file of files) {
      const kind = classifyFile(file);
      if (!kind) {
        setError(`Тип не поддерживается: ${file.name}`);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        setError(`Файл слишком большой: ${file.name} (макс. 3.5 МБ)`);
        continue;
      }
      try {
        const dataBase64 = await readFileAsBase64(file);
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          mimeType: guessMime(file, kind),
          dataBase64,
          kind,
          previewUrl: kind === "image" ? URL.createObjectURL(file) : undefined,
        });
      } catch {
        setError(`Не удалось прочитать: ${file.name}`);
      }
    }

    if (next.length) {
      setPending((prev) => [...prev, ...next].slice(0, MAX_ATTACHMENTS));
    }
  }

  function removePending(id: string) {
    setPending((prev) => {
      const target = prev.find((p) => p.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((p) => p.id !== id);
    });
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if ((!text && pending.length === 0) || sending || !userId) return;

    const sent = pending;
    const userMessage: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: text || "Вложение",
      attachments: sent.length
        ? sent.map(({ name, kind, previewUrl }) => ({ name, kind, previewUrl }))
        : undefined,
    };
    const run = threadRef.current;
    const answer = (message: Omit<ChatMessage, "id" | "role">) =>
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", ...message }]);

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setPending([]);
    setSending(true);
    setError("");

    try {
      const res = await fetch("/api/admin/consultant-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          message: text,
          userId,
          attachments: sent.map(({ name, mimeType, dataBase64 }) => ({ name, mimeType, dataBase64 })),
        }),
      }).catch(() => {
        throw new Error(NO_CONNECTION);
      });
      const data = await res.json().catch(() => ({}));
      if (run !== threadRef.current) return;
      const reply = typeof data.reply === "string" ? data.reply.trim() : "";
      if (!res.ok) {
        if (!reply) throw new Error(data.error || `Ошибка сервера (${res.status})`);
        answer({ content: reply });
        return;
      }
      if (typeof data.model === "string" && data.model) setActiveModel(data.model);
      if (data.silent) {
        answer({ content: "AI промолчал: сработало ключевое слово без ответа." });
        return;
      }
      const fileName = typeof data.keywordFileName === "string" ? data.keywordFileName.trim() : "";
      answer({
        content: (reply || "Пустой ответ") + (fileName ? `\n\nФайл: ${fileName}` : ""),
        suggestApply: Boolean(data.suggestApply),
        qualified: Boolean(data.qualified),
        qualificationReason:
          typeof data.qualificationReason === "string" ? data.qualificationReason : undefined,
      });
    } catch (e) {
      if (run !== threadRef.current) return;
      // Не дошло: возвращаем текст и вложения в поле, а набранное за время отправки ставим следом
      setError(errorText(e));
      setMessages((prev) => prev.filter((m) => m.id !== userMessage.id));
      setInput((now) => [text, now.trim()].filter(Boolean).join(" "));
      setPending((now) => [...sent, ...now]);
    } finally {
      if (run === threadRef.current) setSending(false);
    }
  }

  const canSend = Boolean(userId) && !sending && (input.trim().length > 0 || pending.length > 0);

  return (
    <div className="magent-chat">
      <div className="magent-chat__head">
        <div>
          <h2>Тест-чат</h2>
          {activeModel && (
            <p className="maudit-hint">
              {activeModel === "keyword" ? "Ключевое слово" : getLlmModelLabel(activeModel)}
            </p>
          )}
        </div>
        <button
          type="button"
          className="magent-icon"
          title="Новый чат"
          aria-label="Новый чат"
          onClick={resetThread}
        >
          <Plus size={18} aria-hidden="true" />
        </button>
        {onCollapse && (
          <button
            type="button"
            className="magent-icon"
            title="Свернуть"
            aria-label="Свернуть тест-чат"
            onClick={onCollapse}
          >
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        )}
      </div>

      <div ref={listRef} className="magent-chat__list" aria-live="polite">
        {messages.length === 0 && (
          <p className="maudit-hint magent-chat__empty">
            Напишите как клиент. Например: «Сколько стоит курс?»
          </p>
        )}
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`msales-msg ${msg.role === "user" ? "msales-msg--ai" : "msales-msg--client"}`}
          >
            {msg.attachments && (
              <div className="magent-chat__files">
                {msg.attachments.map((att, idx) =>
                  att.kind === "image" && att.previewUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={idx} src={att.previewUrl} alt={att.name} />
                  ) : (
                    <span key={idx}>
                      <FileText size={15} aria-hidden="true" /> {att.name}
                    </span>
                  )
                )}
              </div>
            )}
            {msg.content}
            {msg.suggestApply && <p className="magent-chat__mark">Предлагает оставить заявку</p>}
            {msg.qualified && (
              <p className="magent-chat__mark is-ok">
                Клиент подходит{msg.qualificationReason ? `: ${msg.qualificationReason}` : ""}
              </p>
            )}
          </div>
        ))}
        {sending && (
          <p className="agent-typing" role="status" aria-label="AI печатает">
            <span />
            <span />
            <span />
          </p>
        )}
      </div>

      {error && (
        <div className="magent-chat__note">
          <AdsNote tone="error">
            {error === NEED_LOGIN ? (
              // Не уводим со страницы сами: на ней могут быть несохранённые правки
              <>
                Вход истёк.{" "}
                <a className="magent-chat__login" href="/login" target="_blank" rel="noopener">
                  Войти в новой вкладке
                </a>
              </>
            ) : (
              error
            )}
          </AdsNote>
        </div>
      )}

      {pending.length > 0 && (
        <div className="magent-chat__pending">
          {pending.map((item) => (
            <div key={item.id}>
              {item.kind === "image" && item.previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.previewUrl} alt="" />
              ) : (
                <FileText size={18} aria-hidden="true" />
              )}
              <span>{item.name}</span>
              <button type="button" aria-label={`Убрать ${item.name}`} onClick={() => removePending(item.id)}>
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      <form onSubmit={onSubmit} className="magent-chat__form">
        <button
          type="button"
          className="magent-icon"
          title="Прикрепить"
          aria-label="Прикрепить фото или файл"
          disabled={sending || !userId || pending.length >= MAX_ATTACHMENTS}
          onClick={() => fileInputRef.current?.click()}
        >
          <Paperclip size={18} aria-hidden="true" />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          hidden
          multiple
          aria-label="Фото или файл для тест-чата"
          accept={`${IMAGE_ACCEPT},${FILE_ACCEPT}`}
          onChange={(e) => {
            // Список опустеет вместе с полем, поэтому файлы забираем сразу
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            void addFiles(files);
          }}
        />
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="Сообщение от имени клиента"
          placeholder="Сообщение клиента"
          disabled={!userId}
          className="mcat-input"
        />
        <button
          type="submit"
          disabled={!canSend}
          aria-label="Отправить"
          className="mcat-btn mcat-btn--primary"
        >
          <Send size={17} aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
