"use client";

import { useCallback, useEffect, useState } from "react";
import { Paperclip, Pencil, Plus, Trash2 } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import { formatBytes, LoadFailed, Switch } from "@/components/agent/AgentControls";
import AgentDialog, { ConfirmDialog } from "@/components/agent/AgentDialog";
import { adminRequest, errorText } from "@/lib/admin-request";
import {
  MAX_KEYWORD_CHARS,
  MAX_KEYWORD_FILE_BYTES,
  MAX_KEYWORD_LINK_CHARS,
  MAX_KEYWORD_MESSAGE_CHARS,
  type AgentKeywordDTO,
  type KeywordMatchMode,
} from "@/lib/keywords";

type Draft = {
  enabled: boolean;
  keyword: string;
  matchMode: KeywordMatchMode;
  message: string;
  link: string;
};

const URL = "/api/admin/keywords";
const FILE_TYPES =
  ".jpg,.jpeg,.png,.gif,.webp,.bmp,.heic,.heif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.rar";
const fileUrl = (id: string) => `${URL}/${encodeURIComponent(id)}/file`;
const isImage = (row: AgentKeywordDTO) =>
  (row.fileMimeType ?? "").toLowerCase().startsWith("image/") ||
  /\.(jpe?g|png|gif|webp|bmp)$/i.test(row.fileName ?? "");
const draftOf = (row?: AgentKeywordDTO): Draft => ({
  enabled: row?.enabled ?? true,
  keyword: row?.keyword ?? "",
  matchMode: row?.matchMode ?? "contains",
  message: row?.message ?? "",
  link: row?.link ?? "",
});

export default function AdminKeywords() {
  const [rows, setRows] = useState<AgentKeywordDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AgentKeywordDTO | "new" | null>(null);
  const [removing, setRemoving] = useState<AgentKeywordDTO | null>(null);

  const refresh = useCallback(async () => {
    const data = await adminRequest<{ keywords?: AgentKeywordDTO[] }>(URL);
    setRows(data.keywords ?? []);
  }, []);

  const load = useCallback(async () => {
    try {
      await refresh();
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [refresh]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка при открытии
    void load();
  }, [load]);

  async function run(id: string, action: () => Promise<unknown>) {
    setBusyId(id);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="mteam-card maudit-stack">
      <div className="mteam-head">
        <div>
          <h2>Ключевые слова</h2>
          <p className="mteam-sub">
            Клиент написал слово, и вместо AI уходит ваш ответ.
          </p>
        </div>
        {rows && (
          <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => setEditing("new")}>
            <Plus size={16} aria-hidden="true" /> Добавить
          </button>
        )}
      </div>
      {error && <AdsNote tone="error">{error}</AdsNote>}
      {!rows ? (
        loadError ? (
          <LoadFailed
            what="Не удалось загрузить слова."
            error={loadError}
            onRetry={() => {
              setLoadError(null);
              void load();
            }}
          />
        ) : (
          <div className="mads-skeleton" role="status" aria-label="Загружаем слова" />
        )
      ) : rows.length === 0 ? (
        <p className="maudit-hint">Слов пока нет.</p>
      ) : (
        <ul className="magent-channels">
          {rows.map((row) => {
            const silent = !row.message.trim() && !row.link.trim() && !row.hasFile;
            const busy = busyId === row.id;
            return (
              <li
                key={row.id}
                className="magent-channel magent-keyword"
                data-off={!row.enabled}
                aria-busy={busy}
              >
                <div className="magent-channel__text">
                  <div className="mteam-row__title">
                    <strong>{row.keyword}</strong>
                    {row.matchMode === "exact" && <span className="mteam-tag">всё сообщение</span>}
                    {silent && <span className="mteam-tag">AI молчит</span>}
                  </div>
                  {row.message.trim() && <p className="magent-clip">{row.message.trim()}</p>}
                  {row.link.trim() && (
                    <a
                      className="magent-link"
                      href={row.link.trim()}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {row.link.trim()}
                    </a>
                  )}
                  {row.hasFile && (
                    <a
                      className="magent-link"
                      href={fileUrl(row.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {isImage(row) ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={fileUrl(row.id)} alt="" />
                      ) : (
                        <Paperclip size={15} aria-hidden="true" />
                      )}
                      {row.fileName || "Файл"}, {formatBytes(row.fileSize)}
                    </a>
                  )}
                </div>
                <div className="magent-channel__side">
                  <div className="magent-keyword__actions">
                    <button
                      type="button"
                      className="magent-icon"
                      title="Изменить"
                      aria-label={`Изменить: ${row.keyword}`}
                      disabled={busyId !== null}
                      onClick={() => setEditing(row)}
                    >
                      <Pencil size={17} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="magent-icon mteam-danger"
                      title="Удалить"
                      aria-label={`Удалить: ${row.keyword}`}
                      disabled={busyId !== null}
                      onClick={() => setRemoving(row)}
                    >
                      <Trash2 size={17} aria-hidden="true" />
                    </button>
                  </div>
                  <Switch
                    checked={row.enabled}
                    disabled={busyId !== null}
                    label={`Слово «${row.keyword}»`}
                    onChange={(enabled) =>
                      void run(row.id, () =>
                        adminRequest(`${URL}/${row.id}`, {
                          method: "PUT",
                          json: { ...draftOf(row), enabled },
                        })
                      )
                    }
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editing && (
        <KeywordDialog
          row={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() =>
            void refresh().catch((e) => setError(`Сохранено, но список не обновился. ${errorText(e)}`))
          }
        />
      )}
      {removing && (
        <ConfirmDialog
          title="Удалить слово?"
          text={`«${removing.keyword}»: дальше на него снова будет отвечать AI.`}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            setRemoving(null);
            void run(id, () => adminRequest(`${URL}/${id}`, { method: "DELETE" }));
          }}
        />
      )}
    </section>
  );
}

function KeywordDialog({
  row,
  onClose,
  onSaved,
}: {
  row?: AgentKeywordDTO;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(row));
  // Слово уже создано, а файл не загрузился: повтор не должен создать второе слово
  const [savedId, setSavedId] = useState(row?.id ?? null);
  const [file, setFile] = useState<File | null>(null);
  const [dropFile, setDropFile] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const oldFile = row?.hasFile && !dropFile ? row.fileName || "Файл" : null;
  const silent = !draft.message.trim() && !draft.link.trim() && !file && !oldFile;

  async function save() {
    setBusy(true);
    setError(null);
    let id = savedId;
    try {
      const data = await adminRequest<{ keyword?: { id?: string } }>(id ? `${URL}/${id}` : URL, {
        method: id ? "PUT" : "POST",
        json: draft,
      });
      id = id ?? data.keyword?.id ?? null;
      setSavedId(id);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      return;
    }
    try {
      if (id && file) {
        const body = new FormData();
        body.append("file", file);
        await adminRequest(fileUrl(id), { method: "POST", body });
      } else if (id && dropFile) {
        await adminRequest(fileUrl(id), { method: "DELETE" });
      }
      onSaved();
      onClose();
    } catch (e) {
      onSaved();
      setError(`Слово сохранено, а файл нет. ${errorText(e)}`);
      setBusy(false);
    }
  }

  return (
    <AgentDialog
      title={row ? "Ключевое слово" : "Новое ключевое слово"}
      onClose={busy ? null : onClose}
      foot={
        <>
          <button type="button" className="mcat-btn mcat-btn--quiet" disabled={busy} onClick={onClose}>
            Отмена
          </button>
          <button
            type="submit"
            form="keyword-form"
            className="mcat-btn mcat-btn--primary"
            disabled={busy || !draft.keyword.trim()}
          >
            {busy ? "Сохраняем…" : "Сохранить"}
          </button>
        </>
      }
    >
      <form
        id="keyword-form"
        className="maudit-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && draft.keyword.trim()) void save();
        }}
      >
        {error && <AdsNote tone="error">{error}</AdsNote>}
        <div>
          <label className="mcat-label" htmlFor="kw-word">
            Слово или фраза
          </label>
          <input
            id="kw-word"
            data-autofocus
            value={draft.keyword}
            maxLength={MAX_KEYWORD_CHARS}
            placeholder="прайс"
            onChange={(e) => setDraft({ ...draft, keyword: e.target.value })}
            className="mcat-input"
          />
          <label className="mteam-check mt-1">
            <input
              type="checkbox"
              checked={draft.matchMode === "exact"}
              onChange={(e) => setDraft({ ...draft, matchMode: e.target.checked ? "exact" : "contains" })}
            />
            Только если клиент написал ровно это
          </label>
        </div>
        <div>
          <label className="mcat-label" htmlFor="kw-message">
            Ответ
          </label>
          <textarea
            id="kw-message"
            rows={4}
            value={draft.message}
            maxLength={MAX_KEYWORD_MESSAGE_CHARS}
            onChange={(e) => setDraft({ ...draft, message: e.target.value })}
            className="mcat-input"
          />
        </div>
        <div>
          <label className="mcat-label" htmlFor="kw-link">
            Ссылка
          </label>
          <input
            id="kw-link"
            inputMode="url"
            value={draft.link}
            maxLength={MAX_KEYWORD_LINK_CHARS}
            placeholder="https://"
            onChange={(e) => setDraft({ ...draft, link: e.target.value })}
            className="mcat-input"
          />
        </div>
        <div>
          <span className="mcat-label">Файл или фото</span>
          <label className="maudit-file" data-picked={Boolean(file || oldFile)}>
            <Paperclip size={18} aria-hidden="true" />
            <span>{file ? `${file.name}, ${formatBytes(file.size)}` : (oldFile ?? "Выбрать файл")}</span>
            <input
              type="file"
              accept={FILE_TYPES}
              disabled={busy}
              aria-label="Файл или фото"
              onChange={(e) => {
                const next = e.target.files?.[0];
                e.target.value = "";
                if (!next) return;
                if (next.size > MAX_KEYWORD_FILE_BYTES) {
                  setError(`Файл больше ${formatBytes(MAX_KEYWORD_FILE_BYTES)}.`);
                  return;
                }
                setError(null);
                setFile(next);
              }}
            />
          </label>
          {(file || oldFile) && (
            <button
              type="button"
              className="maudit-link"
              disabled={busy}
              onClick={() => (file ? setFile(null) : setDropFile(true))}
            >
              Убрать файл
            </button>
          )}
          <p className="maudit-hint mt-2">Файл уходит в Telegram. Для Instagram и WhatsApp лучше ссылка.</p>
        </div>
        <label className="mteam-check">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          />
          Включено
        </label>
        {silent && (
          <p className="maudit-hint is-warn">
            Ответа нет: на это слово AI промолчит. Удобно, когда отвечает другая программа.
          </p>
        )}
      </form>
    </AgentDialog>
  );
}
