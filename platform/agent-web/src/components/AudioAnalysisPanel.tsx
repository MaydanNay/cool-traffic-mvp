"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileAudio,
  LoaderCircle,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import AgentDialog, { ConfirmDialog, useCopy } from "@/components/agent/AgentDialog";
import type {
  AudioAnalysisMode,
  AudioAnalysisRecord,
  AudioModeResult,
} from "@/lib/audio-analysis-service";
import type { WorkspaceRole } from "@/lib/product-access";

const MODES: ReadonlyArray<{ id: AudioAnalysisMode; short: string; label: string }> = [
  { id: "summary", short: "Резюме", label: "Резюме и договорённости" },
  { id: "tasks", short: "Задачи", label: "Задачи и сроки" },
  { id: "sales", short: "Разбор продажи", label: "Разбор продажи" },
  { id: "custom", short: "Свой вопрос", label: "Свой вопрос" },
];

const ACCEPTED_AUDIO = ".ogg,.oga,.opus,.mp3,.wav,.m4a,.mp4,.webm,.flac,audio/*";
const MAX_VISIBLE_RECORDS = 50;

function formatDateRu(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function buildCopyText(record: AudioAnalysisRecord, result: AudioModeResult): string {
  const lines: string[] = [
    record.title,
    `Режим: ${MODES.find((m) => m.id === result.mode)?.label ?? result.mode}`,
  ];
  if (result.prompt) lines.push(`Вопрос: ${result.prompt}`);
  lines.push("");
  if (result.answer) {
    lines.push(result.answer, "");
  } else if (result.summary) {
    lines.push(result.summary, "");
  }
  if (result.highlights.length) {
    lines.push("Ключевые тезисы:");
    for (const h of result.highlights) lines.push(`— ${h}`);
    lines.push("");
  }
  if (result.tasks.length) {
    lines.push("Задачи:");
    for (const t of result.tasks) {
      const meta = [t.owner, t.due].filter(Boolean).join(", ");
      lines.push(`— ${t.title}${meta ? ` (${meta})` : ""}`);
    }
    lines.push("");
  }
  if (result.risks.length) {
    lines.push("Риски и вопросы:");
    for (const r of result.risks) lines.push(`— ${r}`);
    lines.push("");
  }
  if (result.nextSteps.length) {
    lines.push("Следующие шаги:");
    for (const s of result.nextSteps) lines.push(`— ${s}`);
  }
  return lines.join("\n").trim();
}

export default function AudioAnalysisPanel({
  workspaceId,
  role,
  initialRecords,
}: {
  workspaceId: string;
  role: WorkspaceRole;
  initialRecords: AudioAnalysisRecord[];
}) {
  const canEdit = role !== "viewer";
  const [records, setRecords] = useState<AudioAnalysisRecord[]>(initialRecords);
  const [selectedId, setSelectedId] = useState<string | null>(initialRecords[0]?.id ?? null);
  const [search, setSearch] = useState("");

  // Модалка нового разбора
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState("");
  const [inputKind, setInputKind] = useState<"audio" | "text">("audio");
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [transcriptText, setTranscriptText] = useState("");
  const [mode, setMode] = useState<AudioAnalysisMode>("summary");
  const [customPrompt, setCustomPrompt] = useState("");
  const [creating, setCreating] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Вкладка режима в правой карточке
  const [viewMode, setViewMode] = useState<AudioAnalysisMode>("summary");
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [rePrompt, setRePrompt] = useState("");
  const [analyzingMode, setAnalyzingMode] = useState<AudioAnalysisMode | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const copyAnalysis = useCopy();
  const copyTranscript = useCopy();

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return records;
    return records.filter((rec) =>
      `${rec.title} ${rec.filename} ${rec.transcript}`.toLowerCase().includes(q)
    );
  }, [records, search]);

  const selected = useMemo(
    () => records.find((r) => r.id === selectedId) ?? null,
    [records, selectedId]
  );

  const activeResult = selected?.analyses[viewMode] ?? null;

  function chooseRecord(rec: AudioAnalysisRecord) {
    setSelectedId(rec.id);
    setError("");
    setNotice("");
    const firstAvailable = MODES.find((m) => rec.analyses[m.id])?.id ?? "summary";
    setViewMode(firstAvailable);
    setTranscriptOpen(false);
    setRePrompt(rec.analyses.custom?.prompt ?? "");
  }

  function openCreateModal() {
    setCreateError("");
    setCreateOpen(true);
  }

  function closeCreateModal() {
    if (creating) return;
    setCreateError("");
    setCreateOpen(false);
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (creating) return;
    setCreateError("");
    setNotice("");

    if (inputKind === "audio" && !file) {
      setCreateError("Выберите аудиофайл (.ogg, .opus, .mp3, .wav, .m4a, .webm, .flac).");
      return;
    }
    if (inputKind === "text" && transcriptText.trim().length < 10) {
      setCreateError("Вставьте текст расшифровки (минимум 10 символов).");
      return;
    }
    if (mode === "custom" && !customPrompt.trim()) {
      setCreateError("Напишите вопрос для режима «Свой вопрос».");
      return;
    }

    setCreating(true);
    try {
      let res: Response;
      if (inputKind === "audio" && file) {
        const form = new FormData();
        form.append("workspaceId", workspaceId);
        form.append("mode", mode);
        if (title.trim()) form.append("title", title.trim());
        if (mode === "custom") form.append("customPrompt", customPrompt.trim());
        form.append("audio", file);
        res = await fetch("/api/audio", { method: "POST", body: form });
      } else {
        res = await fetch("/api/audio", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId,
            title: title.trim() || undefined,
            mode,
            customPrompt: mode === "custom" ? customPrompt.trim() : undefined,
            transcriptText: transcriptText.trim(),
          }),
        });
      }

      const json = (await res.json().catch(() => null)) as
        | { ok?: boolean; record?: AudioAnalysisRecord; error?: string }
        | null;

      if (!res.ok || !json?.record) {
        setCreateError(json?.error || `Ошибка сервера (${res.status})`);
        return;
      }

      const createdKind = inputKind;
      setRecords((prev) => [json.record!, ...prev].slice(0, MAX_VISIBLE_RECORDS));
      setSelectedId(json.record.id);
      setViewMode(mode);
      setTranscriptOpen(false);
      setRePrompt(mode === "custom" ? customPrompt.trim() : "");
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      setTitle("");
      setTranscriptText("");
      setCustomPrompt("");
      setError("");
      setCreateError("");
      setCreateOpen(false);
      setNotice(createdKind === "audio" ? "Запись расшифрована и разобрана." : "Текст разобран.");
    } catch {
      setCreateError("Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.");
    } finally {
      setCreating(false);
    }
  }

  async function handleRunMode(targetMode: AudioAnalysisMode) {
    if (!selected || analyzingMode) return;
    setError("");
    setNotice("");

    const promptToSend = targetMode === "custom" ? rePrompt.trim() : "";
    if (targetMode === "custom" && !promptToSend) {
      setError("Введите вопрос по записи.");
      return;
    }

    setAnalyzingMode(targetMode);
    try {
      const res = await fetch(`/api/audio/${encodeURIComponent(selected.id)}/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          mode: targetMode,
          customPrompt: promptToSend || undefined,
        }),
      });
      const json = (await res.json().catch(() => null)) as
        | { ok?: boolean; record?: AudioAnalysisRecord; error?: string }
        | null;
      if (!res.ok || !json?.record) {
        setError(json?.error || `Ошибка сервера (${res.status})`);
        return;
      }
      setRecords((prev) => prev.map((r) => (r.id === json.record!.id ? json.record! : r)));
      setViewMode(targetMode);
      setNotice("Готово — новый разбор добавлен без повторного распознавания аудио.");
    } catch {
      setError("Нет связи с сервером.");
    } finally {
      setAnalyzingMode(null);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmDeleteId || deleting) return;
    setDeleting(true);
    setError("");
    try {
      const res = await fetch(
        `/api/audio/${encodeURIComponent(confirmDeleteId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" }
      );
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(json?.error || `Ошибка удаления (${res.status})`);
        return;
      }
      const next = records.filter((r) => r.id !== confirmDeleteId);
      setRecords(next);
      if (selectedId === confirmDeleteId) {
        if (next[0]) {
          chooseRecord(next[0]);
        } else {
          setSelectedId(null);
          setViewMode("summary");
          setTranscriptOpen(false);
          setRePrompt("");
        }
      }
      setNotice("Запись удалена.");
    } catch {
      setError("Нет связи с сервером.");
    } finally {
      setDeleting(false);
      setConfirmDeleteId(null);
    }
  }

  return (
    <div className="mtool maudio">
      <aside className="mtool-side" aria-label="История разборов">
        {canEdit && (
          <button
            type="button"
            className="mcat-btn mcat-btn--primary maudio-new-btn"
            onClick={openCreateModal}
          >
            <Plus size={16} aria-hidden="true" />
            Новый разбор
          </button>
        )}

        <input
          type="search"
          className="mcat-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Найти в истории"
          aria-label="Найти в истории"
        />

        <div className="mquiz-list maudio-list">
          {filtered.map((rec) => {
            const doneCount = Object.keys(rec.analyses).length;
            return (
              <button
                key={rec.id}
                type="button"
                className="maudit-call"
                aria-pressed={rec.id === selectedId}
                onClick={() => chooseRecord(rec)}
              >
                <span className="maudit-call__top">
                  <strong>{rec.title}</strong>
                </span>
                <span className="maudit-call__meta">
                  {formatDateRu(rec.createdAt)} · разборов: {doneCount}
                </span>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <p className="maudit-hint">
              {records.length === 0 ? "Пока нет записей" : "По запросу ничего не нашлось"}
            </p>
          )}
        </div>
      </aside>

      <div className="mtool-main">
        {error && <AdsNote tone="error">{error}</AdsNote>}
        {notice && <AdsNote tone="ok">{notice}</AdsNote>}

        {!selected ? (
          <section className="mteam-card maudit-stack">
            <h2>Загрузите первое голосовое или запись встречи</h2>
            <p className="mteam-sub">
              Сервис автоматически распознаёт русский и казахский язык на вашем сервере, скрывает
              телефоны и email перед AI-разбором и позволяет запускать разные режимы анализа по
              одной расшифровке.
            </p>
            {canEdit && (
              <div>
                <button
                  type="button"
                  className="mcat-btn mcat-btn--primary"
                  onClick={openCreateModal}
                >
                  <Plus size={16} aria-hidden="true" />
                  Новый разбор
                </button>
              </div>
            )}
          </section>
        ) : (
          <section className="mteam-card maudit-stack">
            <div className="maudio-detail-head">
              <div>
                <h2 className="break-words">{selected.title}</h2>
                <p className="mteam-sub">
                  {selected.sourceKind === "audio" ? selected.filename : "Текст"} ·{" "}
                  {formatDateRu(selected.createdAt)} · {selected.transcriptChars} симв.
                </p>
              </div>
              {canEdit && (
                <button
                  type="button"
                  className="maudio-delete"
                  title="Удалить запись"
                  aria-label="Удалить запись"
                  onClick={() => setConfirmDeleteId(selected.id)}
                >
                  <Trash2 size={17} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="maudio-transcript-inline">
              <button
                type="button"
                className="maudio-toggle"
                aria-expanded={transcriptOpen}
                onClick={() => setTranscriptOpen((open) => !open)}
              >
                {transcriptOpen ? "Скрыть расшифровку" : "Посмотреть расшифровку"}
                {transcriptOpen ? (
                  <ChevronUp size={15} aria-hidden="true" />
                ) : (
                  <ChevronDown size={15} aria-hidden="true" />
                )}
              </button>
              {transcriptOpen && (
                <div className="maudio-transcript-box">
                  <button
                    type="button"
                    className="magent-icon maudio-copy"
                    title={copyTranscript.copied ? "Скопировано" : "Скопировать расшифровку"}
                    aria-label={copyTranscript.copied ? "Скопировано" : "Скопировать расшифровку"}
                    onClick={() => void copyTranscript.copy(selected.transcript)}
                  >
                    {copyTranscript.copied ? (
                      <Check size={16} aria-hidden="true" />
                    ) : (
                      <Copy size={16} aria-hidden="true" />
                    )}
                  </button>
                  <pre className="maudio-transcript" tabIndex={0}>
                    {selected.transcript}
                  </pre>
                </div>
              )}
            </div>

            <div className="mcat-tabs" role="group" aria-label="Режим разбора">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="mcat-tab"
                  aria-pressed={viewMode === m.id}
                  onClick={() => setViewMode(m.id)}
                >
                  {m.short}
                  {selected.analyses[m.id] ? " ✓" : ""}
                </button>
              ))}
            </div>

            {canEdit && (viewMode === "custom" || !activeResult) && (
              <div className="maudio-rerun">
                {viewMode === "custom" && (
                  <input
                    className="mcat-input"
                    value={rePrompt}
                    onChange={(e) => setRePrompt(e.target.value)}
                    maxLength={500}
                    placeholder="Задайте вопрос по этой записи…"
                  />
                )}
                <button
                  type="button"
                  className="mcat-btn mcat-btn--primary mcat-btn--sm"
                  disabled={analyzingMode !== null}
                  onClick={() => void handleRunMode(viewMode)}
                >
                  {analyzingMode === viewMode ? (
                    <LoaderCircle className="mads-spin" size={15} aria-hidden="true" />
                  ) : (
                    <Sparkles size={15} aria-hidden="true" />
                  )}
                  {analyzingMode === viewMode
                    ? "Анализируем…"
                    : activeResult
                      ? "Спросить заново"
                      : "Запустить этот разбор"}
                </button>
              </div>
            )}

            {activeResult ? (
              <div className="maudio-result">
                <button
                  type="button"
                  className="magent-icon maudio-copy"
                  title={copyAnalysis.copied ? "Скопировано" : "Скопировать разбор"}
                  aria-label={copyAnalysis.copied ? "Скопировано" : "Скопировать разбор"}
                  onClick={() => void copyAnalysis.copy(buildCopyText(selected, activeResult))}
                >
                  {copyAnalysis.copied ? (
                    <Check size={16} aria-hidden="true" />
                  ) : (
                    <Copy size={16} aria-hidden="true" />
                  )}
                </button>

                {activeResult.prompt && (
                  <p className="maudit-hint">
                    <strong>Вопрос:</strong> {activeResult.prompt}
                  </p>
                )}

                <p className="maudio-summary">{activeResult.answer || activeResult.summary}</p>

                {activeResult.highlights.length > 0 && (
                  <div className="maudio-block">
                    <h3>Ключевые тезисы</h3>
                    <ul className="maudit-points">
                      {activeResult.highlights.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeResult.tasks.length > 0 && (
                  <div className="maudio-block">
                    <h3>Задачи и договорённости</h3>
                    <ul className="maudio-tasks">
                      {activeResult.tasks.map((task, idx) => (
                        <li key={idx}>
                          <strong>{task.title}</strong>
                          {(task.owner || task.due) && (
                            <span>
                              {[task.owner, task.due].filter(Boolean).join(" · ")}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeResult.risks.length > 0 && (
                  <div className="maudio-block">
                    <h3>Риски, возражения и открытые вопросы</h3>
                    <ul className="maudit-points">
                      {activeResult.risks.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeResult.nextSteps.length > 0 && (
                  <div className="maudio-block">
                    <h3>Следующие шаги</h3>
                    <ul className="maudit-points">
                      {activeResult.nextSteps.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <p className="maudit-hint">
                  Обновлено: {formatDateRu(activeResult.analyzedAt)}
                  {activeResult.source === "fallback" ? " · базовый режим" : ""}
                </p>
              </div>
            ) : (
              <p className="maudit-hint">
                Разбор в режиме «{MODES.find((m) => m.id === viewMode)?.label}» ещё не запускался.
              </p>
            )}
          </section>
        )}
      </div>

      {canEdit && createOpen && (
        <AgentDialog
          title="Новый разбор"
          onClose={creating ? null : closeCreateModal}
          foot={
            <>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                disabled={creating}
                onClick={closeCreateModal}
              >
                Отмена
              </button>
              <button
                type="submit"
                form="audio-create-form"
                className="mcat-btn mcat-btn--primary"
                disabled={creating}
              >
                {creating ? (
                  <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />
                ) : (
                  <AudioLines size={16} aria-hidden="true" />
                )}
                {creating
                  ? inputKind === "audio"
                    ? "Расшифровываем и разбираем…"
                    : "Разбираем текст…"
                  : inputKind === "audio"
                    ? "Расшифровать и разобрать"
                    : "Разобрать текст"}
              </button>
            </>
          }
        >
          <form id="audio-create-form" className="maudit-stack" onSubmit={handleCreate}>
            {createError && <AdsNote tone="error">{createError}</AdsNote>}

            <div className="mcat-tabs" role="group" aria-label="Источник">
              <button
                type="button"
                className="mcat-tab"
                aria-pressed={inputKind === "audio"}
                disabled={creating}
                onClick={() => setInputKind("audio")}
              >
                Аудиофайл
              </button>
              <button
                type="button"
                className="mcat-tab"
                aria-pressed={inputKind === "text"}
                disabled={creating}
                onClick={() => setInputKind("text")}
              >
                Текст
              </button>
            </div>

            {inputKind === "audio" ? (
              <label className="maudit-file" data-picked={file ? "true" : "false"}>
                <FileAudio size={20} aria-hidden="true" />
                <span>
                  {file
                    ? `${file.name} (${(file.size / 1024 / 1024).toFixed(1)} МБ)`
                    : "Выберите аудио (.ogg, .opus, .mp3, .m4a, .wav, до 10 МБ)"}
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ACCEPTED_AUDIO}
                  disabled={creating}
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
            ) : (
              <div>
                <label className="mcat-label" htmlFor="audio-text-input">
                  Расшифровка или текст
                </label>
                <textarea
                  id="audio-text-input"
                  rows={4}
                  className="mcat-input"
                  disabled={creating}
                  value={transcriptText}
                  onChange={(e) => setTranscriptText(e.target.value)}
                  placeholder="Вставьте текст встречи или голосового сообщения…"
                />
              </div>
            )}

            <div>
              <label className="mcat-label" htmlFor="audio-title-input">
                Название (необязательно)
              </label>
              <input
                id="audio-title-input"
                className="mcat-input"
                disabled={creating}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
                placeholder="Планёрка отдела продаж"
              />
            </div>

            <div>
              <span className="mcat-label">Режим анализа</span>
              <div className="mtool-chips">
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                    aria-pressed={mode === m.id}
                    disabled={creating}
                    onClick={() => setMode(m.id)}
                  >
                    {m.short}
                  </button>
                ))}
              </div>
            </div>

            {mode === "custom" && (
              <div>
                <label className="mcat-label" htmlFor="audio-custom-prompt">
                  Ваш вопрос по записи
                </label>
                <textarea
                  id="audio-custom-prompt"
                  rows={2}
                  maxLength={500}
                  className="mcat-input"
                  disabled={creating}
                  value={customPrompt}
                  onChange={(e) => setCustomPrompt(e.target.value)}
                  placeholder="Например: выпиши все названные суммы и дедлайны"
                />
              </div>
            )}
          </form>
        </AgentDialog>
      )}

      {confirmDeleteId && (
        <ConfirmDialog
          title="Удалить запись?"
          text="Расшифровка и все AI-разборы для этой записи будут удалены без возможности восстановления."
          action={deleting ? "Удаляем…" : "Удалить"}
          onCancel={() => !deleting && setConfirmDeleteId(null)}
          onConfirm={() => void handleConfirmDelete()}
        />
      )}
    </div>
  );
}
