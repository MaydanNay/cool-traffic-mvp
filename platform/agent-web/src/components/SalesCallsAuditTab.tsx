"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileAudio,
  FileText,
  PhoneCall,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import AuditNotes from "@/components/AuditNotes";
import SalesCallsWebhookPanel from "@/components/SalesCallsWebhookPanel";
import StyledDropdown from "@/components/StyledDropdown";

const MAX_CLIENT_AUDIO_BYTES = 10 * 1024 * 1024; // 10 МБ

const PRESET_OPTIONS = [
  { value: "standard", label: "Стандарт продаж" },
  { value: "clinic", label: "Клиника / стоматология" },
  { value: "b2b", label: "B2B / услуги" },
  { value: "online_school", label: "Онлайн-школа / курсы" },
];

const DEMO_SAMPLE = `Клиент: Алло, здравствуйте! Я оставляла заявку по имплантации зубов, подскажите сколько стоит?
Менеджер: Здравствуйте. Имплантация от 250 тысяч тенге.
Клиент: Ого, а почему так дорого? Я видела в другой клинике дешевле.
Менеджер: Ну, у нас импланты качественные просто, корейские и швейцарские. Поэтому такая цена.
Клиент: Понятно... Ну я подумаю тогда, с мужем посоветуюсь.
Менеджер: Хорошо, думайте. Если надумаете — звоните по этому номеру.
Клиент: Угу, до свидания.
Менеджер: До свидания.`;

type TeamMember = {
  id: string;
  name: string;
  role: string;
};

type DialogueTurn = {
  speaker: "manager" | "client";
  text: string;
};

type ChecklistItem = {
  key: string;
  label: string;
  status: "ok" | "risk" | "missing";
  score: number;
  comment: string;
};

type MistakeItem = {
  quote: string;
  why: string;
  betterReply: string;
};

type CallAuditRow = {
  id: string;
  source?: string;
  managerId: string | null;
  managerName: string | null;
  clientLabel: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  checklistPreset: string;
  status: string;
  errorMessage?: string | null;
  transcriptText: string;
  dialogueJson: DialogueTurn[] | null;
  score: number;
  isLostOpportunity: boolean;
  estimatedLossKzt: number | null;
  checklistJson: ChecklistItem[] | null;
  mistakesJson: MistakeItem[] | null;
  missedObjections: string[];
  summary: string;
  recommendations: string[];
  createdAt: string;
};

type ManagerStats = {
  managerKey: string;
  managerId: string | null;
  managerName: string;
  callsCount: number;
  avgScore: number;
  lostCount: number;
  estimatedLossKzt: number;
};

type CallAuditSummary = {
  totalCalls: number;
  avgScore: number;
  lostCount: number;
  estimatedLossKzt: number;
  topIssues: Array<{ issue: string; count: number }>;
  managers: ManagerStats[];
};

function formatKzt(value: number): string {
  return `${new Intl.NumberFormat("ru-RU").format(value)} ₸`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

function scoreClass(score: number): string {
  return score >= 75 ? "is-ok" : score >= 50 ? "is-mid" : "is-bad";
}

function presetLabel(preset: string): string {
  return PRESET_OPTIONS.find((p) => p.value === preset)?.label || "Стандарт продаж";
}

function sourceLabel(source?: string): string {
  if (!source || source === "manual") return "Вручную";
  if (source === "bitrix24") return "Bitrix24";
  if (source === "amocrm") return "amoCRM";
  if (source === "webhook") return "Вебхук";
  return source;
}

const STATUS_LABELS: Record<string, { label: string; className: string }> = {
  queued: { label: "В очереди", className: "" },
  processing: { label: "Разбираем…", className: "mteam-tag--accent" },
  failed: { label: "Ошибка", className: "mteam-tag--bad" },
};

const CHECK_LABELS = {
  ok: { label: "Хорошо", className: "is-ok", Icon: CheckCircle2 },
  risk: { label: "Риск", className: "is-mid", Icon: AlertTriangle },
  missing: { label: "Пропущено", className: "is-bad", Icon: XCircle },
};

function StatusTag({ status }: { status: string }) {
  const tag = STATUS_LABELS[status];
  return tag ? <span className={`mteam-tag ${tag.className}`}>{tag.label}</span> : null;
}

export default function SalesCallsAuditTab({
  workspaceId,
  role,
  actorId,
  team,
}: {
  workspaceId: string;
  role: "admin" | "manager" | "viewer";
  actorId: string;
  team: TeamMember[];
}) {
  const [calls, setCalls] = useState<CallAuditRow[]>([]);
  const [summary, setSummary] = useState<CallAuditSummary | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showRawTranscript, setShowRawTranscript] = useState(false);

  // Состояние формы загрузки
  const [inputMode, setInputMode] = useState<"audio" | "text">("audio");
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [transcriptText, setTranscriptText] = useState("");
  const [managerId, setManagerId] = useState("");
  const [managerName, setManagerName] = useState("");
  const [clientLabel, setClientLabel] = useState("");
  const [checklistPreset, setChecklistPreset] = useState("standard");
  const [estimatedDealKzt, setEstimatedDealKzt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Inline-подтверждение удаления (без window.confirm)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [statsVersion, setStatsVersion] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  const selectCall = (id: string) => {
    setSelectedId(id);
    setConfirmDeleteId(null);
    setShowRawTranscript(false);
    // На узком экране разбор стоит под списком: без прокрутки кажется, что нажатие не сработало
    const list = listRef.current;
    const detail = detailRef.current;
    if (list && detail && detail.offsetTop > list.offsetTop) {
      requestAnimationFrame(() => {
        detail.focus({ preventScroll: true });
        detail.scrollIntoView({ block: "start" });
      });
    }
  };

  const loadCalls = useCallback(
    async (preferredSelectedId?: string | null) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ workspaceId });
        if (role === "manager") params.set("managerId", actorId);
        const res = await fetch(`/api/crm/audit/calls?${params.toString()}`, {
          cache: "no-store",
        });
        const data = (await res.json().catch(() => ({}))) as {
          calls?: CallAuditRow[];
          summary?: CallAuditSummary;
          error?: string;
        };
        if (!res.ok) {
          setError(data.error || "Не удалось загрузить разборы звонков");
          return;
        }
        const rows = data.calls || [];
        setError(null);
        setCalls(rows);
        setSummary(data.summary || null);
        setSelectedId((prev) => {
          const target = preferredSelectedId ?? prev;
          if (target && rows.some((r) => r.id === target)) return target;
          return rows[0]?.id ?? null;
        });
      } catch {
        setError("Ошибка сети при загрузке звонков");
      } finally {
        setLoading(false);
      }
    },
    [workspaceId, role, actorId]
  );

  useEffect(() => {
    void loadCalls();
  }, [loadCalls]);

  const filteredCalls = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return calls;
    return calls.filter((c) => {
      return (
        (c.managerName || "").toLowerCase().includes(q) ||
        (c.clientLabel || "").toLowerCase().includes(q) ||
        c.filename.toLowerCase().includes(q) ||
        c.summary.toLowerCase().includes(q)
      );
    });
  }, [calls, search]);

  const selectedCall = useMemo(() => calls.find((c) => c.id === selectedId) || null, [calls, selectedId]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0] || null;
    if (!file) {
      setAudioFile(null);
      return;
    }
    if (file.size > MAX_CLIENT_AUDIO_BYTES) {
      setAudioFile(null);
      setError("Файл слишком большой. Максимальный размер — 10 МБ.");
      e.target.value = "";
      return;
    }
    setAudioFile(file);
  };

  const handleLoadDemo = () => {
    setError(null);
    setInputMode("text");
    setTranscriptText(DEMO_SAMPLE);
    setChecklistPreset("clinic");
    setClientLabel("Демо: запрос на имплантацию");
    setEstimatedDealKzt("250000");
    setManagerId("");
    setManagerName("Айгерим (демо)");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMessage(null);

    if (inputMode === "audio") {
      if (!audioFile) {
        setError("Выберите аудиофайл (.mp3, .wav, .m4a, .ogg, .webm, .flac).");
        return;
      }
      if (audioFile.size > MAX_CLIENT_AUDIO_BYTES) {
        setError("Файл слишком большой. Максимальный размер — 10 МБ.");
        return;
      }
    } else if (transcriptText.trim().length < 20) {
      setError("Введите текст расшифровки (минимум 20 символов).");
      return;
    }

    setSubmitting(true);
    setStatusMessage(
      inputMode === "audio"
        ? "Расшифровываем аудио и разбираем по чек-листу…"
        : "Анализируем звонок по чек-листу…"
    );

    try {
      let res: Response;
      if (inputMode === "audio" && audioFile) {
        const fd = new FormData();
        fd.append("workspaceId", workspaceId);
        fd.append("audio", audioFile);
        if (managerId) fd.append("managerId", managerId);
        if (managerName.trim()) fd.append("managerName", managerName.trim());
        if (clientLabel.trim()) fd.append("clientLabel", clientLabel.trim());
        fd.append("checklistPreset", checklistPreset);
        if (estimatedDealKzt.trim()) fd.append("estimatedDealKzt", estimatedDealKzt.trim());

        res = await fetch("/api/crm/audit/calls", {
          method: "POST",
          body: fd,
        });
      } else {
        res = await fetch("/api/crm/audit/calls", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId,
            transcriptText: transcriptText.trim(),
            managerId: managerId || null,
            managerName: managerName.trim() || null,
            clientLabel: clientLabel.trim() || null,
            checklistPreset,
            estimatedDealKzt: estimatedDealKzt.trim() ? Number(estimatedDealKzt.trim()) : null,
          }),
        });
      }

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        call?: CallAuditRow;
        error?: string;
      };
      if (!res.ok || !data.call) {
        if (res.status === 413) {
          setError(data.error || "Файл превышает лимит размера на сервере (макс. 10 МБ).");
        } else if (res.status === 429) {
          setError(data.error || "Слишком много запросов. Подождите несколько минут и повторите.");
        } else if (res.status === 504) {
          setError(
            data.error ||
              "Превышено время ожидания расшифровки. Попробуйте файл поменьше или повторите позже."
          );
        } else if (res.status === 503) {
          setError(
            data.error || "Сервис распознавания речи временно занят. Повторите через несколько секунд."
          );
        } else {
          setError(data.error || "Не удалось разобрать звонок");
        }
        return;
      }

      setAudioFile(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (inputMode === "text") setTranscriptText("");
      setClientLabel("");
      setEstimatedDealKzt("");
      setShowRawTranscript(false);
      await loadCalls(data.call.id);
    } catch {
      setError("Ошибка сети при отправке звонка на разбор");
    } finally {
      setSubmitting(false);
      setStatusMessage(null);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/crm/audit/calls/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" }
      );
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error || "Не удалось удалить разбор звонка");
        return;
      }
      setConfirmDeleteId(null);
      setStatsVersion((v) => v + 1);
      await loadCalls();
    } catch {
      setError("Ошибка сети при удалении звонка");
    } finally {
      setDeleting(false);
    }
  };

  const handleRetryCall = async (id: string) => {
    setRetryingId(id);
    setError(null);
    try {
      const res = await fetch("/api/crm/audit/calls/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          action: "retry_call",
          callId: id,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Не удалось повторить разбор звонка");
        return;
      }
      setStatsVersion((v) => v + 1);
      await loadCalls(id);
    } catch {
      setError("Ошибка сети при повторе разбора звонка");
    } finally {
      setRetryingId(null);
    }
  };

  const exportUrl = useMemo(() => {
    const params = new URLSearchParams({ workspaceId });
    if (role === "manager") params.set("managerId", actorId);
    return `/api/crm/audit/calls/export?${params.toString()}`;
  }, [workspaceId, role, actorId]);

  const hasDialogue = Array.isArray(selectedCall?.dialogueJson) && selectedCall.dialogueJson.length > 0;
  const completed = selectedCall?.status === "completed";

  return (
    <div className="maudit-tab">
      <AuditNotes error={error} onClose={() => setError(null)} />

      {role === "admin" && (
        <SalesCallsWebhookPanel
          workspaceId={workspaceId}
          refreshSignal={statsVersion}
          onQueueProcessed={() => loadCalls()}
        />
      )}

      {role === "admin" && (
        <form onSubmit={handleSubmit} className="mteam-card maudit-stack">
          <div className="maudit-row maudit-row--between">
            <div className="mcat-tabs" role="group" aria-label="Что загружаем">
              <button
                type="button"
                className="mcat-tab"
                aria-pressed={inputMode === "audio"}
                onClick={() => setInputMode("audio")}
              >
                <FileAudio size={15} aria-hidden="true" />
                Аудиофайл
              </button>
              <button
                type="button"
                className="mcat-tab"
                aria-pressed={inputMode === "text"}
                onClick={() => setInputMode("text")}
              >
                <FileText size={15} aria-hidden="true" />
                Текст
              </button>
            </div>
            <button type="button" onClick={handleLoadDemo} className="mcat-btn mcat-btn--quiet">
              <Sparkles size={16} aria-hidden="true" />
              Подставить демо-звонок
            </button>
          </div>

          {inputMode === "audio" ? (
            <div>
              <label className="maudit-file" data-picked={Boolean(audioFile)}>
                <Upload size={20} aria-hidden="true" />
                <span>
                  {audioFile
                    ? `${audioFile.name} (${formatFileSize(audioFile.size)})`
                    : "Выберите запись звонка: mp3, wav, m4a, mp4, ogg, webm или flac до 10 МБ"}
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".mp3,.wav,.m4a,.mp4,.ogg,.oga,.webm,.flac"
                  onChange={handleFileChange}
                />
              </label>
              <p className="maudit-hint mt-2">Аудио не сохраняем. Телефоны и email скрываем до анализа.</p>
            </div>
          ) : (
            <label>
              <span className="mcat-label">Расшифровка, можно с метками «Менеджер:» и «Клиент:»</span>
              <textarea
                rows={6}
                className="mcat-input"
                value={transcriptText}
                onChange={(e) => setTranscriptText(e.target.value)}
                placeholder="Клиент: Алло, здравствуйте, сколько стоит…"
              />
            </label>
          )}

          <div className="maudit-fields">
            <div>
              <span className="mcat-label">Менеджер из команды</span>
              <StyledDropdown
                value={managerId}
                onChange={(val) => {
                  setManagerId(val);
                  if (val) setManagerName("");
                }}
                className="mads-select"
                options={[
                  { value: "", label: "Не выбран" },
                  ...team.map((m) => ({ value: m.id, label: m.name })),
                ]}
              />
            </div>
            <label>
              <span className="mcat-label">Или имя вручную</span>
              <input
                type="text"
                className="mcat-input"
                disabled={Boolean(managerId)}
                value={managerName}
                onChange={(e) => setManagerName(e.target.value)}
                placeholder={managerId ? "Взяли из команды" : "Например, Алия"}
              />
            </label>
            <div>
              <span className="mcat-label">Чек-лист</span>
              <StyledDropdown
                value={checklistPreset}
                onChange={setChecklistPreset}
                className="mads-select"
                options={PRESET_OPTIONS}
              />
            </div>
            <label>
              <span className="mcat-label">Клиент или сделка</span>
              <input
                type="text"
                className="mcat-input"
                value={clientLabel}
                onChange={(e) => setClientLabel(e.target.value)}
                placeholder="Имплантация №42"
              />
            </label>
            <label>
              <span className="mcat-label">Сумма сделки, ₸</span>
              <input
                type="number"
                min={0}
                step={1000}
                className="mcat-input"
                value={estimatedDealKzt}
                onChange={(e) => setEstimatedDealKzt(e.target.value)}
                placeholder="250000"
              />
            </label>
          </div>

          <div className="maudit-row">
            <button type="submit" disabled={submitting} className="mcat-btn mcat-btn--primary">
              <PhoneCall size={16} aria-hidden="true" />
              {submitting ? "Разбираем…" : "Разобрать звонок"}
            </button>
            {statusMessage && (
              <span className="maudit-hint" role="status">
                {statusMessage}
              </span>
            )}
          </div>
        </form>
      )}

      <div className="mteam-card maudit-stack">
        <div className="mteam-head">
          <div>
            <h2>Итоги по звонкам</h2>
          </div>
          <a href={exportUrl} className="mcat-btn mcat-btn--quiet">
            <Download size={16} aria-hidden="true" />
            Скачать CSV
          </a>
        </div>
        <dl className="mteam-stats">
          <div>
            <dt>Средний балл</dt>
            <dd className={summary?.totalCalls ? scoreClass(summary.avgScore) : ""}>
              {summary?.totalCalls ? `${summary.avgScore}/100` : "—"}
            </dd>
          </div>
          <div>
            <dt>Разобрано звонков</dt>
            <dd>{summary ? summary.totalCalls : "—"}</dd>
          </div>
          <div>
            <dt>Можем потерять сделок</dt>
            <dd className={summary?.lostCount ? "is-bad" : ""}>{summary ? summary.lostCount : "—"}</dd>
          </div>
          <div>
            <dt>Возможные потери</dt>
            <dd>{summary?.estimatedLossKzt ? formatKzt(summary.estimatedLossKzt) : "—"}</dd>
          </div>
        </dl>
      </div>

      {summary && summary.managers.length > 0 && (
        <div className="mteam-card">
          <h2>Рейтинг менеджеров</h2>
          <div className="mteam-table" tabIndex={0} role="region" aria-label="Рейтинг менеджеров">
            <table>
              <thead>
                <tr>
                  <th>Менеджер</th>
                  <th>Звонков</th>
                  <th>Средний балл</th>
                  <th>Можем потерять</th>
                  <th>Возможные потери</th>
                </tr>
              </thead>
              <tbody>
                {summary.managers.map((m) => (
                  <tr key={m.managerKey}>
                    <th scope="row">{m.managerName}</th>
                    <td>{m.callsCount}</td>
                    <td className={scoreClass(m.avgScore)}>{m.avgScore}/100</td>
                    <td>{m.lostCount}</td>
                    <td>{m.estimatedLossKzt > 0 ? formatKzt(m.estimatedLossKzt) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {loading && calls.length === 0 ? (
        <div className="mads-skeleton" role="status" aria-label="Загружаем разборы звонков" />
      ) : calls.length === 0 ? (
        !error && (
          <div className="mteam-card mads-empty">
            Разборов звонков пока нет.
            {role === "admin" && " Загрузите запись или подставьте демо-звонок."}
          </div>
        )
      ) : (
        <div className="maudit-calls" aria-busy={loading}>
          <div className="maudit-calls__list" ref={listRef}>
            <input
              type="search"
              className="mcat-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Менеджер, клиент или файл"
              aria-label="Поиск по звонкам"
            />
            <div className="maudit-calls__scroll">
              {filteredCalls.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="maudit-call"
                  aria-pressed={c.id === selectedId}
                  onClick={() => selectCall(c.id)}
                >
                  <span className="maudit-call__top">
                    <strong>{c.clientLabel || c.filename}</strong>
                    {c.status === "completed" && <b className={scoreClass(c.score)}>{c.score}</b>}
                  </span>
                  <span className="maudit-call__meta">
                    {c.managerName || "Без менеджера"} · {formatDate(c.createdAt)} · {sourceLabel(c.source)}
                  </span>
                  {(c.status !== "completed" || c.isLostOpportunity) && (
                    <span className="maudit-row">
                      <StatusTag status={c.status} />
                      {c.status === "completed" && c.isLostOpportunity && (
                        <span className="mteam-tag mteam-tag--bad">
                          Потеря{c.estimatedLossKzt ? ` · ${formatKzt(c.estimatedLossKzt)}` : ""}
                        </span>
                      )}
                    </span>
                  )}
                </button>
              ))}
              {filteredCalls.length === 0 && <p className="mads-empty">Ничего не нашлось</p>}
            </div>
          </div>

          <div
            ref={detailRef}
            tabIndex={-1}
            role="region"
            aria-label="Разбор звонка"
            className="mteam-card maudit-detail"
          >
            {selectedCall && (
              <>
                <div className="mteam-head">
                  <div>
                    <div className="maudit-row">
                      <h2>{selectedCall.clientLabel || selectedCall.filename}</h2>
                      {completed && (
                        <span className={`maudit-score ${scoreClass(selectedCall.score)}`}>
                          {selectedCall.score}/100
                        </span>
                      )}
                      <StatusTag status={selectedCall.status} />
                      {completed && selectedCall.isLostOpportunity && (
                        <span className="mteam-tag mteam-tag--bad">
                          Потеря сделки
                          {selectedCall.estimatedLossKzt
                            ? ` · ${formatKzt(selectedCall.estimatedLossKzt)}`
                            : ""}
                        </span>
                      )}
                    </div>
                    <p className="mteam-meta">
                      {selectedCall.managerName || "Без менеджера"} · {formatDate(selectedCall.createdAt)} ·{" "}
                      {sourceLabel(selectedCall.source)} · {presetLabel(selectedCall.checklistPreset)} ·{" "}
                      {selectedCall.filename}
                    </p>
                  </div>

                  {role === "admin" && (
                    <div className="mteam-actions">
                      {selectedCall.status === "failed" && (
                        <button
                          type="button"
                          disabled={retryingId === selectedCall.id}
                          onClick={() => handleRetryCall(selectedCall.id)}
                          className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                        >
                          <RefreshCw
                            size={15}
                            aria-hidden="true"
                            className={retryingId === selectedCall.id ? "mads-spin" : ""}
                          />
                          Повторить
                        </button>
                      )}
                      {confirmDeleteId === selectedCall.id ? (
                        <>
                          <button
                            type="button"
                            disabled={deleting}
                            onClick={() => handleConfirmDelete(selectedCall.id)}
                            className="mcat-btn mcat-btn--quiet mcat-btn--sm is-bad"
                          >
                            {deleting ? "Удаляем…" : "Удалить навсегда"}
                          </button>
                          <button
                            type="button"
                            autoFocus
                            disabled={deleting}
                            onClick={() => {
                              setConfirmDeleteId(null);
                              detailRef.current?.focus({ preventScroll: true });
                            }}
                            className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                          >
                            Отмена
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(selectedCall.id)}
                          className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                        >
                          <Trash2 size={15} aria-hidden="true" />
                          Удалить
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {selectedCall.status === "failed" && selectedCall.errorMessage && (
                  <AdsNote tone="error">Не разобрали: {selectedCall.errorMessage}</AdsNote>
                )}

                {(selectedCall.summary || selectedCall.recommendations.length > 0) && (
                  <div>
                    <h3>Итог</h3>
                    {selectedCall.summary && <p className="maudit-text">{selectedCall.summary}</p>}
                    {selectedCall.recommendations.length > 0 && (
                      <ul className="maudit-points">
                        {selectedCall.recommendations.map((rec, i) => (
                          <li key={i}>{rec}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {Array.isArray(selectedCall.checklistJson) && selectedCall.checklistJson.length > 0 && (
                  <div>
                    <h3>Чек-лист звонка</h3>
                    <div className="maudit-checks">
                      {selectedCall.checklistJson.map((item) => {
                        const { label, className, Icon } = CHECK_LABELS[item.status] ?? CHECK_LABELS.missing;
                        return (
                          <div key={item.key} className="maudit-check">
                            <div>
                              <strong>{item.label}</strong>
                              <span className={className}>
                                <Icon size={14} aria-hidden="true" />
                                {label}
                              </span>
                            </div>
                            <p>{item.comment}</p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {Array.isArray(selectedCall.mistakesJson) && selectedCall.mistakesJson.length > 0 && (
                  <div>
                    <h3>Ошибки и ответ лучше</h3>
                    <div className="maudit-mistakes">
                      {selectedCall.mistakesJson.map((m, idx) => (
                        <dl key={idx}>
                          <div>
                            <dt className="is-bad">Как сказали</dt>
                            <dd>«{m.quote}»</dd>
                          </div>
                          <div>
                            <dt>Почему клиент остыл</dt>
                            <dd>{m.why}</dd>
                          </div>
                          <div>
                            <dt className="is-ok">Как лучше ответить</dt>
                            <dd>{m.betterReply}</dd>
                          </div>
                        </dl>
                      ))}
                    </div>
                  </div>
                )}

                {selectedCall.transcriptText && (
                  <div>
                    <div className="maudit-row maudit-row--between">
                      <h3>Расшифровка</h3>
                      {hasDialogue && (
                        <button
                          type="button"
                          onClick={() => setShowRawTranscript((v) => !v)}
                          className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                        >
                          {showRawTranscript ? "Показать по ролям" : "Исходный текст"}
                        </button>
                      )}
                    </div>
                    <div className="maudit-talk" tabIndex={0} role="region" aria-label="Текст разговора">
                      {hasDialogue && !showRawTranscript
                        ? selectedCall.dialogueJson!.map((turn, idx) => (
                            <div key={idx} data-who={turn.speaker}>
                              <b>{turn.speaker === "manager" ? "Менеджер" : "Клиент"}</b>
                              {turn.text}
                            </div>
                          ))
                        : selectedCall.transcriptText}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
