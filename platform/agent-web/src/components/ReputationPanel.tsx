"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Plus,
  Send,
  Settings,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import AgentDialog from "@/components/agent/AgentDialog";
import AuditNotes from "@/components/AuditNotes";
import StyledDropdown from "@/components/StyledDropdown";

type ReputationRow = {
  id: string;
  token: string;
  reviewUrl: string;
  source: string;
  clientName: string | null;
  clientPhoneMasked: string | null;
  branchName: string | null;
  channel: string;
  deliveryStatus: string;
  deliveryError: string | null;
  status: string;
  rating: number | null;
  feedbackText: string | null;
  issueCategory: string | null;
  aiDraftReply: string | null;
  redirectedTo: string | null;
  resolutionNote: string | null;
  createdAt: string;
};

type ReputationSummary = {
  total: number;
  pending: number;
  positive: number;
  intercepted: number;
  resolved: number;
  redirectedClicks: number;
  avgRating: number | null;
  topCategories: Array<{ category: string; count: number }>;
};

type PublicReputationConfig = {
  brandName: string;
  welcomeQuestion: string;
  positiveMinRating: number;
  twoGisUrl: string | null;
  googleMapsUrl: string | null;
  yandexMapsUrl: string | null;
  autoSendOnCrmWon: boolean;
  whatsappChannel: "auto" | "wazzup" | "whatsapp" | "none";
  whatsappTemplate: string;
  telegramAlertsEnabled: boolean;
  telegramChatId: string | null;
  webhookEnabled: boolean;
  webhookSecretConfigured: boolean;
  webhookSecretLast4: string | null;
};

const FILTER_TABS = [
  { key: "all", label: "Все" },
  { key: "intercepted", label: "Жалобы" },
  { key: "positive", label: "Хорошие" },
  { key: "pending", label: "Ждём оценку" },
  { key: "resolved", label: "Решённые" },
] as const;

const STATUS_TAGS: Record<string, { label: string; className: string }> = {
  intercepted: { label: "Жалоба", className: "mteam-tag--bad" },
  positive: { label: "Хорошая оценка", className: "maudit-tag--ok is-ok" },
  resolved: { label: "Решено", className: "" },
  pending: { label: "Ждём оценку", className: "" },
};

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

function sourceLabel(source: string): string {
  if (source === "crm_won") return "Сделка в CRM";
  if (source === "webhook") return "Вебхук";
  if (source === "demo") return "Демо";
  return "Вручную";
}

function platformLabel(plat: string | null): string | null {
  if (plat === "2gis") return "2ГИС";
  if (plat === "google") return "Google Maps";
  if (plat === "yandex") return "Яндекс Карты";
  return null;
}

export default function ReputationPanel({
  workspaceId,
  role,
}: {
  workspaceId: string;
  role: "admin" | "manager" | "viewer";
}) {
  const [rows, setRows] = useState<ReputationRow[]>([]);
  const [summary, setSummary] = useState<ReputationSummary | null>(null);
  const [tgReady, setTgReady] = useState(false);
  const [filter, setFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Форма создания приглашения (модальное окно)
  const [createOpen, setCreateOpen] = useState(false);
  const [clientName, setClientName] = useState("");
  const [phone, setPhone] = useState("");
  const [branchName, setBranchName] = useState("");
  const [sendWhatsApp, setSendWhatsApp] = useState(false);
  const [creating, setCreating] = useState(false);
  const [lastCreatedUrl, setLastCreatedUrl] = useState<string | null>(null);

  // Настройки модуля
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cfg, setCfg] = useState<PublicReputationConfig | null>(null);
  const [brandName, setBrandName] = useState("Наша компания");
  const [welcomeQuestion, setWelcomeQuestion] = useState("Как прошёл ваш визит? Поставьте оценку от 1 до 5");
  const [positiveMinRating, setPositiveMinRating] = useState("4");
  const [twoGisUrl, setTwoGisUrl] = useState("");
  const [googleMapsUrl, setGoogleMapsUrl] = useState("");
  const [yandexMapsUrl, setYandexMapsUrl] = useState("");
  const [autoSendOnCrmWon, setAutoSendOnCrmWon] = useState(false);
  const [whatsappChannel, setWhatsappChannel] = useState("auto");
  const [whatsappTemplate, setWhatsappTemplate] = useState("");
  const [telegramAlertsEnabled, setTelegramAlertsEnabled] = useState(false);
  const [telegramChatId, setTelegramChatId] = useState("");
  const [webhookEnabled, setWebhookEnabled] = useState(false);
  const [generatedSecret, setGeneratedSecret] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Закрытие негатива / удаление
  const [resolveNoteById, setResolveNoteById] = useState<Record<string, string>>({});
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Прокручивается сам раздел: без фокуса на нём не работают PageDown и пробел
  const pageRef = useRef<HTMLElement>(null);
  useEffect(() => pageRef.current?.focus({ preventScroll: true }), []);

  // Быстрое переключение фильтров: показываем ответ только на последний запрос
  const listSeq = useRef(0);

  const loadList = useCallback(async () => {
    const seq = ++listSeq.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ workspaceId });
      if (filter !== "all") params.set("status", filter);
      const res = await fetch(`/api/crm/reputation?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        requests?: ReputationRow[];
        summary?: ReputationSummary;
        telegramBotConfigured?: boolean;
        error?: string;
      };
      if (seq !== listSeq.current) return;
      if (!res.ok) {
        setError(data.error || "Не удалось загрузить обращения");
        return;
      }
      setError(null);
      setRows(data.requests || []);
      setSummary(data.summary || null);
      setTgReady(Boolean(data.telegramBotConfigured));
    } catch {
      if (seq === listSeq.current) setError("Ошибка сети при загрузке обращений");
    } finally {
      if (seq === listSeq.current) setLoading(false);
    }
  }, [workspaceId, filter]);

  const applyConfig = useCallback((next: PublicReputationConfig) => {
    setCfg(next);
    setBrandName(next.brandName);
    setWelcomeQuestion(next.welcomeQuestion);
    setPositiveMinRating(String(next.positiveMinRating));
    setTwoGisUrl(next.twoGisUrl || "");
    setGoogleMapsUrl(next.googleMapsUrl || "");
    setYandexMapsUrl(next.yandexMapsUrl || "");
    setAutoSendOnCrmWon(next.autoSendOnCrmWon);
    setWhatsappChannel(next.whatsappChannel);
    setWhatsappTemplate(next.whatsappTemplate);
    setTelegramAlertsEnabled(next.telegramAlertsEnabled);
    setTelegramChatId(next.telegramChatId || "");
    setWebhookEnabled(next.webhookEnabled);
  }, []);

  const loadSettings = useCallback(async () => {
    if (role !== "admin") return;
    try {
      const res = await fetch(`/api/crm/reputation/settings?workspaceId=${encodeURIComponent(workspaceId)}`, {
        cache: "no-store",
      });
      const data = (await res.json().catch(() => ({}))) as {
        config?: PublicReputationConfig;
        telegramBotConfigured?: boolean;
        error?: string;
      };
      if (!res.ok || !data.config) {
        setSettingsError(data.error || "Не удалось загрузить настройки. Обновите страницу.");
        return;
      }
      applyConfig(data.config);
      setTgReady(Boolean(data.telegramBotConfigured));
    } catch {
      setSettingsError("Ошибка сети при загрузке настроек. Обновите страницу.");
    }
  }, [workspaceId, role, applyConfig]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const webhookUrl = useMemo(() => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://agent.ai-pro-school.kz";
    return `${origin}/api/webhooks/reputation/${encodeURIComponent(workspaceId)}`;
  }, [workspaceId]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      setError("Не удалось скопировать в буфер обмена");
    }
  };

  const handleCreate = async (opts?: { demoNegative?: boolean; demoLink?: boolean }) => {
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/reputation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          clientName: opts?.demoLink ? "Демо-клиент" : clientName.trim() || null,
          phone: opts?.demoLink || opts?.demoNegative ? null : phone.trim() || null,
          branchName: branchName.trim() || null,
          sendWhatsApp: opts?.demoLink || opts?.demoNegative ? false : sendWhatsApp,
          demoNegative: Boolean(opts?.demoNegative),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        reviewUrl?: string;
        request?: ReputationRow;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Не удалось создать запрос отзыва");
        return;
      }
      if (opts?.demoNegative) {
        setNotice("Добавили демо-жалобу с черновиком ответа.");
        setFilter("intercepted");
        setCreateOpen(false);
      } else {
        setLastCreatedUrl(data.reviewUrl || null);
        setClientName("");
        setPhone("");
        if (data.request?.deliveryStatus === "sent") {
          setNotice("Приглашение отправлено клиенту в WhatsApp.");
          setCreateOpen(false);
        } else {
          setNotice("Ссылка для оценки создана — скопируйте её или откройте как клиент.");
        }
      }
      await loadList();
    } catch {
      setError("Ошибка сети при создании запроса");
    } finally {
      setCreating(false);
    }
  };

  const handleSaveSettings = async (rotateSecret = false) => {
    setSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/reputation/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          brandName,
          welcomeQuestion,
          positiveMinRating: Number(positiveMinRating),
          twoGisUrl: twoGisUrl.trim() || null,
          googleMapsUrl: googleMapsUrl.trim() || null,
          yandexMapsUrl: yandexMapsUrl.trim() || null,
          autoSendOnCrmWon,
          whatsappChannel,
          whatsappTemplate,
          telegramAlertsEnabled,
          telegramChatId: telegramChatId.trim() || null,
          webhookEnabled,
          rotateSecret,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        config?: PublicReputationConfig;
        generatedSecret?: string;
        error?: string;
      };
      if (!res.ok || !data.config) {
        setError(data.error || "Не удалось сохранить настройки");
        return;
      }
      applyConfig(data.config);
      if (data.generatedSecret) {
        setGeneratedSecret(data.generatedSecret);
        setNotice("Новый секрет вебхука создан — скопируйте его сейчас, повторно он не покажется.");
      } else {
        setNotice("Настройки AI-репутации сохранены.");
        setSettingsOpen(false);
      }
    } catch {
      setError("Ошибка сети при сохранении настроек");
    } finally {
      setSavingSettings(false);
    }
  };

  const handleResolve = async (id: string) => {
    setResolvingId(id);
    setError(null);
    try {
      const res = await fetch(
        `/api/crm/reputation/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId,
            resolutionNote: resolveNoteById[id] || "",
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Не удалось закрыть обращение");
        return;
      }
      setNotice("Обращение отмечено как решённое.");
      await loadList();
    } catch {
      setError("Ошибка сети при закрытии обращения");
    } finally {
      setResolvingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setError(null);
    try {
      const res = await fetch(
        `/api/crm/reputation/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" }
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || "Не удалось удалить запись");
        return;
      }
      setConfirmDeleteId(null);
      await loadList();
    } catch {
      setError("Ошибка сети при удалении записи");
    } finally {
      setDeletingId(null);
    }
  };

  const webhookSnippet = `POST ${webhookUrl}\nHeader: X-Reputation-Webhook-Secret: ${generatedSecret || "<ВАШ_СЕКРЕТ>"}\nContent-Type: application/json\n\n{\n  "externalOrderId": "visit_1042",\n  "clientName": "Айгерим",\n  "phone": "+77015554433",\n  "branchName": "Алматы, Абая",\n  "sendWhatsApp": true\n}`;

  const canSave = Boolean(cfg) && !savingSettings;

  return (
    <section ref={pageRef} tabIndex={-1} className="maudit-page" aria-label="AI-репутация">
      <div className="maudit-wrap">
        <header className="maudit-head">
          <div>
            <h1>AI-репутация</h1>
            <p>
              Клиент ставит оценку и может оставить отзыв в 2ГИС или Google. Жалоба сразу приходит вам с
              черновиком ответа
            </p>
          </div>
          <div className="mteam-actions">
            {role === "admin" && (
              <>
                <button
                  type="button"
                  className="mcat-btn mcat-btn--primary"
                  onClick={() => {
                    setError(null);
                    setLastCreatedUrl(null);
                    setCreateOpen(true);
                  }}
                >
                  <Plus size={16} aria-hidden="true" />
                  Новый запрос
                </button>
                <button
                  type="button"
                  className="mcat-btn mcat-btn--quiet"
                  onClick={() => {
                    setError(null);
                    setSettingsOpen(true);
                  }}
                >
                  <Settings size={16} aria-hidden="true" />
                  Настройки
                </button>
              </>
            )}
            <a
              href={`/api/crm/reputation/export?workspaceId=${encodeURIComponent(workspaceId)}`}
              className="mcat-btn mcat-btn--quiet"
            >
              <Download size={16} aria-hidden="true" />
              Скачать CSV
            </a>
          </div>
        </header>

        <AuditNotes
          error={error}
          notice={notice}
          onClose={() => {
            setError(null);
            setNotice(null);
          }}
        />

        <dl className="mteam-stats">
          <div>
            <dt>Средняя оценка</dt>
            <dd>{summary?.avgRating ?? "—"}</dd>
          </div>
          <div>
            <dt>Всего запросов</dt>
            <dd>{summary ? summary.total : "—"}</dd>
          </div>
          <div>
            <dt>Хороших оценок</dt>
            <dd>{summary ? summary.positive : "—"}</dd>
          </div>
          <div>
            <dt>Перешли на карты</dt>
            <dd>{summary ? summary.redirectedClicks : "—"}</dd>
          </div>
          <div>
            <dt>Открытых жалоб</dt>
            <dd className={summary?.intercepted ? "is-bad" : ""}>{summary ? summary.intercepted : "—"}</dd>
          </div>
          <div>
            <dt>Жалоб решено</dt>
            <dd>{summary ? summary.resolved : "—"}</dd>
          </div>
        </dl>

        <div className="mcat-tabs" role="group" aria-label="Какие отзывы показать">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className="mcat-tab"
              aria-pressed={filter === tab.key}
              onClick={() => setFilter(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading && rows.length === 0 ? (
          <div className="mads-skeleton" role="status" aria-label="Загружаем отзывы" />
        ) : rows.length === 0 ? (
          !error && (
            <div className="mteam-card mads-empty">
              {filter === "all" ? "Запросов пока нет." : "Здесь пусто."}
              {role === "admin" &&
                filter === "all" &&
                " Нажмите «Новый запрос», чтобы создать приглашение или демо-жалобу."}
            </div>
          )
        ) : (
          <div className="maudit-list" aria-busy={loading}>
            {rows.map((r) => {
              const tag = STATUS_TAGS[r.status];
              const platform = platformLabel(r.redirectedTo);
              return (
                <article key={r.id} className="mteam-card maudit-review">
                  <div className="mteam-head">
                    <div>
                      <div className="maudit-review__title">
                        <strong>{r.clientName || "Клиент"}</strong>
                        {r.rating !== null && (
                          <span className="maudit-stars" aria-label={`Оценка ${r.rating} из 5`}>
                            {r.rating}
                            <Star size={15} aria-hidden="true" />
                          </span>
                        )}
                        {tag && <span className={`mteam-tag ${tag.className}`}>{tag.label}</span>}
                        {platform && <span className="mteam-tag">Переход в {platform}</span>}
                      </div>
                      <p className="mteam-meta">
                        {[formatDate(r.createdAt), r.clientPhoneMasked, r.branchName, sourceLabel(r.source)]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>

                    {role === "admin" && (
                      <div className="mteam-actions">
                        {confirmDeleteId === r.id ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingId === r.id}
                              onClick={() => handleDelete(r.id)}
                              className="mcat-btn mcat-btn--quiet mcat-btn--sm is-bad"
                            >
                              {deletingId === r.id ? "Удаляем…" : "Удалить навсегда"}
                            </button>
                            <button
                              type="button"
                              autoFocus
                              disabled={deletingId === r.id}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                pageRef.current?.focus({ preventScroll: true });
                              }}
                              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                            >
                              Отмена
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(r.id)}
                            className="mcat-btn mcat-btn--sm maudit-ghost"
                            aria-label={`Удалить: ${r.clientName || "Клиент"}`}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {r.status === "pending" && (
                    <div className="maudit-row">
                      <a href={r.reviewUrl} target="_blank" rel="noopener noreferrer" className="maudit-link">
                        Страница оценки
                        <ExternalLink size={14} aria-hidden="true" />
                      </a>
                      <button
                        type="button"
                        onClick={() => copyText(r.id, r.reviewUrl)}
                        className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                      >
                        {copiedKey === r.id ? <Check size={15} /> : <Copy size={15} />}
                        Скопировать ссылку
                      </button>
                      {r.deliveryError && <span className="maudit-hint is-warn">{r.deliveryError}</span>}
                    </div>
                  )}

                  {(r.status === "intercepted" || r.status === "resolved") && (
                    <div className="maudit-quotes">
                      <div>
                        <div className="maudit-row maudit-row--between">
                          <h3>Жалоба клиента</h3>
                          {r.issueCategory && <span className="mteam-tag">{r.issueCategory}</span>}
                        </div>
                        <p>{r.feedbackText || "Клиент ничего не написал."}</p>
                      </div>
                      {r.aiDraftReply && (
                        <div>
                          <div className="maudit-row maudit-row--between">
                            <h3>Черновик ответа</h3>
                            <button
                              type="button"
                              onClick={() => copyText(`reply-${r.id}`, r.aiDraftReply!)}
                              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                            >
                              {copiedKey === `reply-${r.id}` ? <Check size={15} /> : <Copy size={15} />}
                              Копировать
                            </button>
                          </div>
                          <p>{r.aiDraftReply}</p>
                        </div>
                      )}
                    </div>
                  )}

                  {r.status === "intercepted" && role !== "viewer" && (
                    <div className="maudit-resolve">
                      <input
                        type="text"
                        className="mcat-input"
                        value={resolveNoteById[r.id] || ""}
                        onChange={(e) => setResolveNoteById((prev) => ({ ...prev, [r.id]: e.target.value }))}
                        placeholder="Что сделали: позвонили, подарили скидку"
                        aria-label="Что сделали по жалобе"
                      />
                      <button
                        type="button"
                        disabled={resolvingId === r.id}
                        onClick={() => handleResolve(r.id)}
                        className="mcat-btn mcat-btn--primary"
                      >
                        {resolvingId === r.id ? "Сохраняем…" : "Отметить решённой"}
                      </button>
                    </div>
                  )}

                  {r.status === "resolved" && r.resolutionNote && (
                    <p className="maudit-hint">Решение: {r.resolutionNote}</p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {role === "admin" && createOpen && (
        <AgentDialog
          wide
          title="Новый запрос отзыва"
          onClose={creating ? null : () => setCreateOpen(false)}
          foot={
            <>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
              >
                Закрыть
              </button>
              <button
                type="button"
                disabled={creating}
                onClick={() => handleCreate()}
                className="mcat-btn mcat-btn--primary"
              >
                <Send size={16} aria-hidden="true" />
                {creating ? "Создаём…" : "Создать запрос"}
              </button>
            </>
          }
        >
          {error && <AdsNote tone="error">{error}</AdsNote>}

          <div className="mteam-actions">
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreate({ demoLink: true })}
              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
            >
              <Link2 size={15} aria-hidden="true" />
              Демо-ссылка
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreate({ demoNegative: true })}
              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
            >
              <Sparkles size={15} aria-hidden="true" />
              Демо-жалоба
            </button>
          </div>

          <div className="maudit-fields">
            <label>
              <span className="mcat-label">Имя клиента</span>
              <input
                type="text"
                className="mcat-input"
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="Айгерим"
              />
            </label>
            <label>
              <span className="mcat-label">Телефон для WhatsApp</span>
              <input
                type="tel"
                className="mcat-input"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+7 701 555 44 33"
              />
            </label>
            <label>
              <span className="mcat-label">Филиал или услуга</span>
              <input
                type="text"
                className="mcat-input"
                value={branchName}
                onChange={(e) => setBranchName(e.target.value)}
                placeholder="Алматы, Абая"
              />
            </label>
          </div>

          <div>
            <label className="mteam-check">
              <input
                type="checkbox"
                checked={sendWhatsApp}
                onChange={(e) => setSendWhatsApp(e.target.checked)}
              />
              Сразу отправить в WhatsApp
            </label>
            <p className="maudit-hint">Полный номер не сохраняем.</p>
          </div>

          {lastCreatedUrl && (
            <AdsNote tone="ok">
              <div className="maudit-row">
                <a href={lastCreatedUrl} target="_blank" rel="noopener noreferrer" className="maudit-link">
                  Открыть как клиент
                  <ExternalLink size={14} aria-hidden="true" />
                </a>
                <button
                  type="button"
                  onClick={() => copyText("lastUrl", lastCreatedUrl)}
                  className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                >
                  {copiedKey === "lastUrl" ? <Check size={15} /> : <Copy size={15} />}
                  Скопировать ссылку
                </button>
              </div>
            </AdsNote>
          )}
        </AgentDialog>
      )}

      {role === "admin" && settingsOpen && (
        <AgentDialog
          wide
          title="Настройки"
          onClose={savingSettings ? null : () => setSettingsOpen(false)}
          foot={
            <>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                disabled={savingSettings}
                onClick={() => setSettingsOpen(false)}
              >
                Закрыть
              </button>
              <button
                type="button"
                disabled={!canSave}
                onClick={() => handleSaveSettings(false)}
                className="mcat-btn mcat-btn--primary"
              >
                {savingSettings ? "Сохраняем…" : "Сохранить настройки"}
              </button>
            </>
          }
        >
          {error && <AdsNote tone="error">{error}</AdsNote>}
          {settingsError && !cfg && <p className="maudit-hint is-bad">{settingsError}</p>}

          <div className="maudit-stack">
            <div className="maudit-fields maudit-fields--wide">
              <label>
                <span className="mcat-label">Название компании</span>
                <input
                  type="text"
                  className="mcat-input"
                  value={brandName}
                  onChange={(e) => setBrandName(e.target.value)}
                />
              </label>
              <div>
                <span className="mcat-label">Какие оценки считать хорошими</span>
                <StyledDropdown
                  value={positiveMinRating}
                  onChange={setPositiveMinRating}
                  className="mads-select"
                  options={[
                    { value: "4", label: "4★ и 5★, ниже — жалоба вам" },
                    { value: "5", label: "Только 5★, ниже — жалоба вам" },
                  ]}
                />
              </div>
              <label>
                <span className="mcat-label">Вопрос клиенту</span>
                <input
                  type="text"
                  className="mcat-input"
                  value={welcomeQuestion}
                  onChange={(e) => setWelcomeQuestion(e.target.value)}
                />
              </label>
            </div>
          </div>

          <div className="maudit-block">
            <h3>Где оставить отзыв</h3>
            <div className="maudit-fields maudit-fields--wide">
              <label>
                <span className="mcat-label">2ГИС</span>
                <input
                  type="url"
                  className="mcat-input"
                  value={twoGisUrl}
                  onChange={(e) => setTwoGisUrl(e.target.value)}
                  placeholder="https://2gis.kz/almaty/firm/..."
                />
              </label>
              <label>
                <span className="mcat-label">Google Maps</span>
                <input
                  type="url"
                  className="mcat-input"
                  value={googleMapsUrl}
                  onChange={(e) => setGoogleMapsUrl(e.target.value)}
                  placeholder="https://g.page/r/..."
                />
              </label>
              <label>
                <span className="mcat-label">Яндекс Карты</span>
                <input
                  type="url"
                  className="mcat-input"
                  value={yandexMapsUrl}
                  onChange={(e) => setYandexMapsUrl(e.target.value)}
                  placeholder="https://yandex.kz/maps/org/..."
                />
              </label>
            </div>
          </div>

          <div className="maudit-block">
            <h3>Приглашение в WhatsApp</h3>
            <label className="mteam-check">
              <input
                type="checkbox"
                checked={autoSendOnCrmWon}
                onChange={(e) => setAutoSendOnCrmWon(e.target.checked)}
              />
              Спрашивать оценку, когда сделка в CRM стала «Успешно»
            </label>
            <div>
              <span className="mcat-label">Канал</span>
              <StyledDropdown
                value={whatsappChannel}
                onChange={setWhatsappChannel}
                className="mads-select"
                options={[
                  { value: "auto", label: "Авто (Wazzup или Meta)" },
                  { value: "wazzup", label: "Только Wazzup" },
                  { value: "whatsapp", label: "Только Meta Cloud API" },
                  { value: "none", label: "Только ссылка вручную" },
                ]}
              />
            </div>
            <label>
              <span className="mcat-label">
                Текст сообщения. Подставим: {"{namePart}"} имя, {"{brandName}"} компанию,{" "}
                {"{reviewUrl}"} ссылку
              </span>
              <textarea
                rows={3}
                className="mcat-input"
                value={whatsappTemplate}
                onChange={(e) => setWhatsappTemplate(e.target.value)}
              />
            </label>
          </div>

          <div className="maudit-block">
            <h3>Уведомления в Telegram</h3>
            <label className="mteam-check">
              <input
                type="checkbox"
                checked={telegramAlertsEnabled}
                onChange={(e) => setTelegramAlertsEnabled(e.target.checked)}
              />
              Сообщать о жалобах
            </label>
            <label>
              <span className="mcat-label">ID чата</span>
              <input
                type="text"
                className="mcat-input"
                value={telegramChatId}
                onChange={(e) => setTelegramChatId(e.target.value)}
                placeholder="-1001234567890"
              />
            </label>
            {cfg && !tgReady && (
              <p className="maudit-hint is-warn">Бот не подключён на сервере (ADMIN_BOT_TOKEN)</p>
            )}
          </div>

          <div className="maudit-block">
            <h3>Запросы из других систем</h3>
            <label className="mteam-check">
              <input
                type="checkbox"
                checked={webhookEnabled}
                onChange={(e) => setWebhookEnabled(e.target.checked)}
              />
              Принимать вебхук из Altegio, amoCRM или Bitrix24
            </label>
            <div className="maudit-row maudit-row--between">
              <span className="maudit-hint">
                Секрет:{" "}
                {cfg?.webhookSecretConfigured ? `••••${cfg.webhookSecretLast4 || ""}` : "не создан"}
              </span>
              <button
                type="button"
                disabled={!canSave}
                onClick={() => handleSaveSettings(true)}
                className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              >
                {cfg?.webhookSecretConfigured ? "Обновить секрет" : "Создать секрет"}
              </button>
            </div>
            {generatedSecret && (
              <div className="maudit-secret">
                <div>
                  Скопируйте секрет сейчас, второй раз не покажем
                  <code>{generatedSecret}</code>
                </div>
                <button
                  type="button"
                  onClick={() => copyText("secret", generatedSecret)}
                  className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                >
                  {copiedKey === "secret" ? <Check size={15} /> : <Copy size={15} />}
                  Копировать
                </button>
              </div>
            )}
            <pre className="maudit-code" tabIndex={0}>
              {webhookSnippet}
            </pre>
          </div>
        </AgentDialog>
      )}
    </section>
  );
}
