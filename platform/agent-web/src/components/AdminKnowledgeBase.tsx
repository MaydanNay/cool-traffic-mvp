"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FileText, LoaderCircle, Search, Trash2, Upload } from "lucide-react";
import AdminConsultantSettings from "@/components/AdminConsultantSettings";
import AdminPromptSettings from "@/components/AdminPromptSettings";
import AdsNote from "@/components/ads/AdsNote";
import { formatBytes, LoadFailed, SaveRow } from "@/components/agent/AgentControls";
import { ConfirmDialog, TextDialog } from "@/components/agent/AgentDialog";
import { adminRequest, errorText } from "@/lib/admin-request";
import { DEFAULT_SALES_KNOWLEDGE, MAX_KNOWLEDGE_CHARS } from "@/lib/agent-settings-defaults";

type KnowledgeDoc = {
  id: string;
  title: string;
  filename: string;
  sizeBytes: number;
  status: string;
  error: string | null;
  charCount: number;
  preview: string;
};
type KnowledgeReply = {
  knowledgeBase?: string;
  documents?: KnowledgeDoc[];
  assembled?: string;
  limits?: { maxFileBytes?: number };
};
type RagStatus = {
  readyDocs: number;
  indexedDocs: number;
  totalChunks: number;
  mode: "hybrid" | "fts" | "empty";
  lastEmbeddingError: string | null;
};
type RagChunk = {
  id: string;
  filename: string;
  heading: string | null;
  content: string;
  matchSource: "hybrid" | "fts" | "vector";
};
type Note = { tone: "ok" | "error"; text: string } | null;

const RAG_URL = "/api/admin/knowledge/rag";
const RAG_MODE = { hybrid: "По словам и смыслу", fts: "Только по словам", empty: "Файлов в поиске нет" };
const MATCH = { hybrid: "слова и смысл", fts: "совпали слова", vector: "похоже по смыслу" };
const num = (n: number) => n.toLocaleString("ru-RU");

export default function AdminKnowledgeBase() {
  const [data, setData] = useState<KnowledgeReply | null>(null);
  const [text, setText] = useState(DEFAULT_SALES_KNOWLEDGE);
  const [savedText, setSavedText] = useState(DEFAULT_SALES_KNOWLEDGE);
  const savedRef = useRef(DEFAULT_SALES_KNOWLEDGE);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [textNote, setTextNote] = useState<Note>(null);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [assembledOpen, setAssembledOpen] = useState(false);
  const [rag, setRag] = useState<RagStatus | null | undefined>(undefined);

  /** Обновляет данные. Несохранённый текст «О компании» остаётся. */
  const refresh = useCallback(async () => {
    const next = await adminRequest<KnowledgeReply>("/api/admin/knowledge", { login: true });
    const stored = next.knowledgeBase ?? DEFAULT_SALES_KNOWLEDGE;
    const before = savedRef.current;
    savedRef.current = stored;
    setSavedText(stored);
    setText((now) => (now === before ? stored : now));
    setData(next);
  }, []);

  const load = useCallback(async () => {
    try {
      await refresh();
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [refresh]);

  const loadRag = useCallback(async () => {
    setRag(await adminRequest<RagStatus>(RAG_URL).catch(() => null));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка при открытии
    void load();
    void loadRag();
  }, [load, loadRag]);

  async function saveText() {
    setSaving(true);
    setTextNote(null);
    try {
      await adminRequest("/api/admin/knowledge", {
        method: "PUT",
        json: { knowledgeBase: text },
        login: true,
      });
      savedRef.current = text;
      setSavedText(text);
      setTextNote({ tone: "ok", text: "Текст сохранён." });
      await refresh().catch(() => undefined);
    } catch (e) {
      setTextNote({ tone: "error", text: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="maudit-head">
        <div>
          <h1>AI-продавец</h1>
          <p>Отвечает по каталогу, тексту о компании и вашим файлам.</p>
        </div>
        {data && (
          <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => setAssembledOpen(true)}>
            Что знает AI
          </button>
        )}
      </div>

      <AdminConsultantSettings section="ai" revision={revision} />

      <AdminPromptSettings
        knowledgeBase={text}
        onSaved={(knowledge) => {
          setRevision((n) => n + 1);
          if (knowledge === undefined) return;
          savedRef.current = knowledge;
          setSavedText(knowledge);
          setText(knowledge);
          void refresh().catch(() => undefined);
        }}
      />

      {data ? (
        <>
          <section className="mteam-card maudit-stack">
            <div>
              <h2>
                <label htmlFor="company-text">О компании</label>
              </h2>
              <p className="mteam-sub">Что и от кого продаём. Цены AI берёт из каталога.</p>
            </div>
            <div>
              <textarea
                id="company-text"
                rows={12}
                maxLength={MAX_KNOWLEDGE_CHARS}
                value={text}
                disabled={saving}
                onChange={(e) => {
                  setText(e.target.value);
                  setTextNote(null);
                }}
                className="mcat-input"
              />
              <p className="magent-count">
                {num(text.length)} из {num(MAX_KNOWLEDGE_CHARS)}
              </p>
            </div>
            <div className="maudit-row magent-templates">
              <span className="maudit-hint">Заполнить по шаблону:</span>
              <button
                type="button"
                disabled={saving}
                className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                onClick={() => {
                  setText(DEFAULT_SALES_KNOWLEDGE);
                  setTextNote(null);
                }}
              >
                Стандартный
              </button>
            </div>
            {textNote && <AdsNote tone={textNote.tone}>{textNote.text}</AdsNote>}
            <SaveRow
              dirty={text !== savedText}
              saving={saving}
              onSave={() => void saveText()}
              onCancel={() => {
                setText(savedText);
                setTextNote(null);
              }}
            />
          </section>

          <FilesCard
            docs={data.documents ?? []}
            maxBytes={data.limits?.maxFileBytes ?? 5 * 1024 * 1024}
            onChanged={async () => {
              await refresh();
              void loadRag();
            }}
          />
          <SearchCard status={rag} onStatus={setRag} />
        </>
      ) : loadError ? (
        <section className="mteam-card">
          <LoadFailed
            what="Не удалось загрузить знания."
            error={loadError}
            onRetry={() => {
              setLoadError(null);
              void load();
            }}
          />
        </section>
      ) : (
        <div className="mads-skeleton" role="status" aria-label="Загружаем знания" />
      )}

      {assembledOpen && data && (
        <TextDialog
          title="Что знает AI"
          sub={`Каталог и текст «О компании», ${num((data.assembled ?? "").length)} символов. Файлы добавляются по теме вопроса.`}
          text={data.assembled || "Пока пусто."}
          onClose={() => setAssembledOpen(false)}
        />
      )}
    </>
  );
}

function FilesCard({
  docs,
  maxBytes,
  onChanged,
}: {
  docs: KnowledgeDoc[];
  maxBytes: number;
  onChanged: () => Promise<void>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [removing, setRemoving] = useState<KnowledgeDoc | null>(null);
  const [viewer, setViewer] = useState<{
    id: string;
    title: string;
    sub: string;
    text: string | null;
  } | null>(null);

  async function run(key: string, action: () => Promise<unknown>, done: string) {
    setBusy(key);
    setNote(null);
    try {
      await action();
      setNote({ tone: "ok", text: done });
      await onChanged().catch(() =>
        setNote({ tone: "error", text: `${done} Но список не обновился, перезагрузите страницу.` })
      );
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  function upload(file: File) {
    if (file.size > maxBytes) {
      setNote({ tone: "error", text: `Файл больше ${formatBytes(maxBytes)}: ${file.name}` });
      return;
    }
    const body = new FormData();
    body.set("file", file);
    void run(
      "upload",
      () => adminRequest("/api/admin/knowledge", { method: "POST", body }),
      `Файл загружен: ${file.name}.`
    );
  }

  async function view(doc: KnowledgeDoc) {
    const title = doc.title || doc.filename;
    setNote(null);
    setViewer({ id: doc.id, title, sub: doc.filename, text: null });
    try {
      const { document } = await adminRequest<{ document?: { text?: string; error?: string | null } }>(
        `/api/admin/knowledge/${encodeURIComponent(doc.id)}`
      );
      const text = document?.text || document?.error || "Пусто: из этого файла AI ничего не узнает.";
      setViewer((now) =>
        now?.id === doc.id ? { ...now, sub: `Текст, который AI увидел в файле ${doc.filename}`, text } : now
      );
    } catch (e) {
      setViewer((now) => (now?.id === doc.id ? null : now));
      setNote({ tone: "error", text: errorText(e) });
    }
  }

  return (
    <section className="mteam-card maudit-stack">
      <div className="mteam-head">
        <div>
          <h2>Файлы</h2>
          <p className="mteam-sub">
            Прайс, программа, частые вопросы. TXT, MD, CSV, JSON, PDF, а также сканы и фото (JPG, PNG) до {formatBytes(maxBytes)}.
          </p>
        </div>
        <button
          type="button"
          className="mcat-btn mcat-btn--quiet"
          disabled={busy !== null}
          onClick={() => fileRef.current?.click()}
        >
          {busy === "upload" ? (
            <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />
          ) : (
            <Upload size={16} aria-hidden="true" />
          )}
          {busy === "upload" ? "Загружаем…" : "Загрузить файл"}
        </button>
        <input
          ref={fileRef}
          type="file"
          hidden
          aria-label="Файл для базы знаний"
          accept=".txt,.md,.markdown,.csv,.json,.pdf,.jpg,.jpeg,.png,image/jpeg,image/png,text/plain,text/markdown,text/csv,application/json,application/pdf"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) upload(file);
          }}
        />
      </div>
      {note && <AdsNote tone={note.tone}>{note.text}</AdsNote>}
      {docs.length === 0 ? (
        <p className="maudit-hint">Файлов пока нет.</p>
      ) : (
        <ul className="magent-channels">
          {docs.map((doc) => {
            const title = doc.title || doc.filename;
            const failed = doc.status === "FAILED";
            return (
              <li key={doc.id} className="magent-channel" aria-busy={busy === doc.id}>
                <div className="magent-channel__text">
                  <strong>{title}</strong>
                  <p className="maudit-hint">
                    {formatBytes(doc.sizeBytes)}
                    {doc.status === "READY" && `, ${num(doc.charCount)} символов текста`}
                    {!failed && doc.status !== "READY" && ", обрабатывается"}
                  </p>
                  {failed && <p className="maudit-hint is-bad">Не удалось прочитать файл. {doc.error}</p>}
                  {doc.status === "READY" && doc.preview && <p className="magent-clip">{doc.preview}</p>}
                </div>
                <div className="magent-channel__side">
                  <button
                    type="button"
                    className="magent-icon"
                    title="Посмотреть текст"
                    aria-label={`Посмотреть текст: ${title}`}
                    onClick={() => void view(doc)}
                  >
                    <FileText size={18} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="magent-icon mteam-danger"
                    title="Удалить"
                    aria-label={`Удалить: ${title}`}
                    disabled={busy !== null}
                    onClick={() => setRemoving(doc)}
                  >
                    <Trash2 size={18} aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {viewer && <TextDialog {...viewer} onClose={() => setViewer(null)} />}
      {removing && (
        <ConfirmDialog
          title="Удалить файл?"
          text={`«${removing.title || removing.filename}» пропадёт из знаний AI. Вернуть можно только повторной загрузкой.`}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const doc = removing;
            setRemoving(null);
            void run(
              doc.id,
              () => adminRequest(`/api/admin/knowledge/${encodeURIComponent(doc.id)}`, { method: "DELETE" }),
              "Файл удалён."
            );
          }}
        />
      )}
    </section>
  );
}

function SearchCard({
  status,
  onStatus,
}: {
  /** undefined: загружается, null: сервис не ответил */
  status: RagStatus | null | undefined;
  onStatus: (status: RagStatus) => void;
}) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<"index" | "search" | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [chunks, setChunks] = useState<RagChunk[] | null>(null);

  async function run(kind: "index" | "search", action: () => Promise<void>) {
    setBusy(kind);
    setNote(null);
    try {
      await action();
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  const reindex = () =>
    run("index", async () => {
      const data = await adminRequest<{ status?: RagStatus; result?: { indexedDocs?: number } }>(RAG_URL, {
        method: "POST",
        json: { action: "reindex", force: true },
      });
      if (data.status) onStatus(data.status);
      setNote({ tone: "ok", text: `Поиск обновлён. Файлов: ${data.result?.indexedDocs ?? 0}.` });
    });

  const search = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (!q || busy) return;
    void run("search", async () => {
      const data = await adminRequest<{ chunks?: RagChunk[] }>(RAG_URL, {
        method: "POST",
        json: { action: "search", query: q, topK: 5 },
      });
      setChunks(data.chunks ?? []);
    });
  };

  return (
    <section className="mteam-card maudit-stack">
      <div className="mteam-head">
        <div>
          <h2>Поиск по файлам</h2>
          <p className="mteam-sub">
            {status === undefined
              ? "Проверяем…"
              : status === null
                ? "Состояние поиска сейчас недоступно."
                : `${RAG_MODE[status.mode]}. Файлов в поиске: ${status.indexedDocs} из ${status.readyDocs}.`}
          </p>
        </div>
        <button
          type="button"
          className="mcat-btn mcat-btn--quiet mcat-btn--sm"
          disabled={busy !== null}
          onClick={() => void reindex()}
        >
          {busy === "index" ? "Обновляем…" : "Обновить поиск"}
        </button>
      </div>
      {status?.lastEmbeddingError && (
        <p className="maudit-hint is-warn">Поиск по смыслу не работает: {status.lastEmbeddingError}</p>
      )}
      <form className="maudit-line magent-line" onSubmit={search}>
        <input
          value={query}
          maxLength={500}
          aria-label="Вопрос для проверки поиска"
          placeholder="Например: сколько стоит курс"
          onChange={(e) => setQuery(e.target.value)}
          className="mcat-input"
        />
        <button type="submit" className="mcat-btn mcat-btn--quiet" disabled={busy !== null || !query.trim()}>
          <Search size={16} aria-hidden="true" /> {busy === "search" ? "Ищем…" : "Проверить"}
        </button>
      </form>
      {note && <AdsNote tone={note.tone}>{note.text}</AdsNote>}
      {chunks && (
        <div className="maudit-list" aria-live="polite" aria-busy={busy === "search"}>
          {chunks.length === 0 && <p className="maudit-hint">Ничего подходящего в файлах нет.</p>}
          {chunks.map((chunk) => (
            <div key={chunk.id} className="magent-chunk">
              <p className="maudit-hint">
                <b>{[chunk.filename, chunk.heading].filter(Boolean).join(" · ")}</b>
                <span>{MATCH[chunk.matchSource] ?? ""}</span>
              </p>
              <p className="magent-clip">{chunk.content}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
