"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Copy, Play, RefreshCw, Send } from "lucide-react";
import AuditNotes from "@/components/AuditNotes";
import StyledDropdown from "@/components/StyledDropdown";

const PRESET_OPTIONS = [
  { value: "standard", label: "Стандарт продаж" },
  { value: "clinic", label: "Клиника / стоматология" },
  { value: "b2b", label: "B2B / услуги" },
  { value: "online_school", label: "Онлайн-школа / курсы" },
];

const TIMEZONE_OPTIONS = [
  { value: "Asia/Almaty", label: "Алматы / Астана (UTC+5)" },
  { value: "Asia/Aqtobe", label: "Актобе / Атырау (UTC+5)" },
  { value: "Asia/Tashkent", label: "Ташкент (UTC+5)" },
  { value: "Asia/Bishkek", label: "Бишкек (UTC+6)" },
  { value: "Europe/Moscow", label: "Москва (UTC+3)" },
  { value: "UTC", label: "UTC" },
];

type PublicWebhookConfig = {
  enabled: boolean;
  secretConfigured: boolean;
  secretLast4: string | null;
  defaultPreset: string;
  defaultDealKzt: number | null;
  allowedRecordingHosts: string[];
  telegramAlertsEnabled: boolean;
  telegramChatId: string | null;
  alertScoreThreshold: number;
  dailyDigestEnabled: boolean;
  dailyDigestTime: string;
  dailyDigestTimezone: string;
  lastDailyDigestDate: string | null;
};

type QueueStats = {
  queued: number;
  processing: number;
  failed: number;
};

export default function SalesCallsWebhookPanel({
  workspaceId,
  onQueueProcessed,
  refreshSignal = 0,
}: {
  workspaceId: string;
  onQueueProcessed: () => Promise<void> | void;
  refreshSignal?: number;
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [config, setConfig] = useState<PublicWebhookConfig | null>(null);
  const [queueStats, setQueueStats] = useState<QueueStats>({
    queued: 0,
    processing: 0,
    failed: 0,
  });
  const [telegramBotConfigured, setTelegramBotConfigured] = useState(false);

  // Редактируемые поля
  const [enabled, setEnabled] = useState(false);
  const [defaultPreset, setDefaultPreset] = useState("standard");
  const [defaultDealKzt, setDefaultDealKzt] = useState("");
  const [allowedHostsText, setAllowedHostsText] = useState("");
  const [telegramAlertsEnabled, setTelegramAlertsEnabled] = useState(false);
  const [telegramChatId, setTelegramChatId] = useState("");
  const [alertScoreThreshold, setAlertScoreThreshold] = useState("50");
  const [dailyDigestEnabled, setDailyDigestEnabled] = useState(false);
  const [dailyDigestTime, setDailyDigestTime] = useState("20:00");
  const [dailyDigestTimezone, setDailyDigestTimezone] = useState("Asia/Almaty");

  const [generatedSecret, setGeneratedSecret] = useState<string | null>(null);
  const [snippetTab, setSnippetTab] = useState<"generic" | "bitrix24" | "amocrm">("generic");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const applyServerState = useCallback(
    (nextCfg: PublicWebhookConfig, nextStats: QueueStats, botReady: boolean) => {
      setConfig(nextCfg);
      setQueueStats(nextStats);
      setTelegramBotConfigured(botReady);
      setEnabled(nextCfg.enabled);
      setDefaultPreset(nextCfg.defaultPreset || "standard");
      setDefaultDealKzt(nextCfg.defaultDealKzt ? String(nextCfg.defaultDealKzt) : "");
      setAllowedHostsText((nextCfg.allowedRecordingHosts || []).join(", "));
      setTelegramAlertsEnabled(nextCfg.telegramAlertsEnabled);
      setTelegramChatId(nextCfg.telegramChatId || "");
      setAlertScoreThreshold(String(nextCfg.alertScoreThreshold ?? 50));
      setDailyDigestEnabled(Boolean(nextCfg.dailyDigestEnabled));
      setDailyDigestTime(nextCfg.dailyDigestTime || "20:00");
      setDailyDigestTimezone(nextCfg.dailyDigestTimezone || "Asia/Almaty");
      setLoaded(true);
    },
    []
  );

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/crm/audit/calls/settings?workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        config?: PublicWebhookConfig;
        queueStats?: QueueStats;
        telegramBotConfigured?: boolean;
        error?: string;
      };
      if (!res.ok || !data.config) {
        setError(data.error || "Не удалось загрузить настройки автоприёма");
        return;
      }
      applyServerState(
        data.config,
        data.queueStats || { queued: 0, processing: 0, failed: 0 },
        Boolean(data.telegramBotConfigured)
      );
    } catch {
      setError("Ошибка сети при загрузке настроек автоприёма");
    }
  }, [workspaceId, applyServerState]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings, refreshSignal]);

  const webhookUrl = useMemo(() => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://agent.ai-pro-school.kz";
    return `${origin}/api/webhooks/calls/${encodeURIComponent(workspaceId)}`;
  }, [workspaceId]);

  const snippetText = useMemo(() => {
    const secretPlaceholder = generatedSecret || "<ВАШ_СЕКРЕТ>";
    if (snippetTab === "bitrix24") {
      return `POST ${webhookUrl}?provider=bitrix24\nHeader: X-Call-Webhook-Secret: ${secretPlaceholder}\nContent-Type: application/x-www-form-urlencoded\n\ndata[CALL_ID]=call_123&data[RECORD_FILE_URL]=https://.../record.mp3&data[PORTAL_USER_ID]=7&data[CALL_DURATION]=145&data[PHONE_NUMBER]=+77010000000`;
    }
    if (snippetTab === "amocrm") {
      return `POST ${webhookUrl}?provider=amocrm\nHeader: X-Call-Webhook-Secret: ${secretPlaceholder}\nContent-Type: application/x-www-form-urlencoded\n\nleads[note][0][note][params][uniq]=amo_123&leads[note][0][note][params][link]=https://.../record.mp3&leads[note][0][note][params][duration]=120&leads[note][0][note][params][phone]=+77010000000`;
    }
    return `POST ${webhookUrl}\nHeader: X-Call-Webhook-Secret: ${secretPlaceholder}\nContent-Type: application/json\n\n{\n  "externalCallId": "call_123",\n  "source": "sipuni",\n  "recordingUrl": "https://cdn.example.kz/calls/123.mp3",\n  "managerName": "Алия",\n  "clientLabel": "Заявка #42",\n  "estimatedDealKzt": 250000,\n  "checklistPreset": "${defaultPreset}"\n}`;
  }, [snippetTab, webhookUrl, generatedSecret, defaultPreset]);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      setError("Не удалось скопировать в буфер обмена");
    }
  };

  const handleSave = async (rotateSecret = false) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/audit/calls/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          enabled,
          defaultPreset,
          defaultDealKzt: defaultDealKzt.trim() ? Number(defaultDealKzt.trim()) : null,
          allowedRecordingHosts: allowedHostsText,
          telegramAlertsEnabled,
          telegramChatId: telegramChatId.trim() || null,
          alertScoreThreshold: Number(alertScoreThreshold || 50),
          dailyDigestEnabled,
          dailyDigestTime,
          dailyDigestTimezone,
          rotateSecret,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        config?: PublicWebhookConfig;
        generatedSecret?: string;
        queueStats?: QueueStats;
        telegramBotConfigured?: boolean;
        error?: string;
      };
      if (!res.ok || !data.config) {
        setError(data.error || "Не удалось сохранить настройки");
        return;
      }
      applyServerState(data.config, data.queueStats || queueStats, Boolean(data.telegramBotConfigured));
      if (data.generatedSecret) {
        setGeneratedSecret(data.generatedSecret);
        setNotice("Новый секрет создан — скопируйте его сейчас, повторно он не покажется.");
      } else {
        setNotice("Настройки автоприёма сохранены.");
      }
    } catch {
      setError("Ошибка сети при сохранении настроек");
    } finally {
      setSaving(false);
    }
  };

  const runAction = async (action: "process_queue" | "test_webhook" | "send_digest") => {
    setBusyAction(action);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/crm/audit/calls/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, action }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        queueStats?: QueueStats;
        result?: { processed: number; completed: number; requeued: number; failed: number };
        digest?: { totalCalls: number; avgScore: number; lostCount: number };
        error?: string;
      };
      if (!res.ok) {
        setError(data.error || "Не удалось выполнить действие");
        return;
      }
      if (data.queueStats) setQueueStats(data.queueStats);
      if (action === "process_queue" && data.result) {
        setNotice(
          `Очередь обработана: завершено ${data.result.completed}, повторно в очереди ${data.result.requeued}, ошибок ${data.result.failed}.`
        );
        await onQueueProcessed();
      } else if (action === "test_webhook") {
        setNotice("Тестовый звонок прошёл через очередь и добавлен в список ниже.");
        await onQueueProcessed();
      } else if (action === "send_digest" && data.digest) {
        setNotice(
          `Сводка за 24 ч отправлена в Telegram (звонков: ${data.digest.totalCalls}, средний балл: ${data.digest.avgScore}/100).`
        );
      }
    } catch {
      setError("Ошибка сети при выполнении действия");
    } finally {
      setBusyAction(null);
    }
  };

  const pendingTotal = queueStats.queued + queueStats.processing;

  return (
    <div className="mteam-card maudit-stack">
      <div className="maudit-fold">
        <button
          type="button"
          className="maudit-fold__btn"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span>
            Автоприём звонков
            <span className={`mteam-tag ${config?.enabled ? "mteam-tag--accent" : ""}`}>
              {config ? (config.enabled ? "Включён" : "Выключен") : "…"}
            </span>
            {pendingTotal > 0 && <span className="mteam-tag">В очереди: {pendingTotal}</span>}
            {queueStats.failed > 0 && (
              <span className="mteam-tag mteam-tag--bad">Ошибок: {queueStats.failed}</span>
            )}
          </span>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
        <div className="mteam-actions">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => runAction("process_queue")}
            className="mcat-btn mcat-btn--quiet mcat-btn--sm"
          >
            <RefreshCw
              size={15}
              aria-hidden="true"
              className={busyAction === "process_queue" ? "mads-spin" : ""}
            />
            Обработать очередь
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => runAction("test_webhook")}
            className="mcat-btn mcat-btn--quiet mcat-btn--sm"
          >
            <Play size={15} aria-hidden="true" />
            {busyAction === "test_webhook" ? "Запускаем…" : "Тестовый звонок"}
          </button>
        </div>
      </div>

      <AuditNotes
        error={error}
        notice={notice}
        onClose={() => {
          setError(null);
          setNotice(null);
        }}
      />

      {open && (
        <>
          <div className="maudit-block">
            <label className="mteam-check">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              Принимать звонки из Bitrix24, amoCRM и телефонии
            </label>
            <div>
              <label className="mcat-label" htmlFor="calls-webhook-url">
                Адрес вебхука
              </label>
              <div className="maudit-line">
                <input
                  id="calls-webhook-url"
                  type="text"
                  readOnly
                  value={webhookUrl}
                  className="mcat-input"
                />
                <button
                  type="button"
                  onClick={() => copyValue("url", webhookUrl)}
                  className="mcat-btn mcat-btn--quiet"
                  aria-label="Скопировать адрес"
                >
                  {copiedKey === "url" ? <Check size={16} /> : <Copy size={16} />}
                </button>
              </div>
            </div>
            <div className="maudit-row maudit-row--between">
              <span className="maudit-hint">
                Секрет: {config?.secretConfigured ? `••••${config.secretLast4 || ""}` : "не создан"}
              </span>
              <button
                type="button"
                disabled={saving || !loaded}
                onClick={() => handleSave(true)}
                className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              >
                {config?.secretConfigured ? "Обновить секрет" : "Создать секрет"}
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
                  onClick={() => copyValue("secret", generatedSecret)}
                  className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                >
                  {copiedKey === "secret" ? <Check size={15} /> : <Copy size={15} />}
                  Копировать
                </button>
              </div>
            )}
            <div className="maudit-fields">
              <div>
                <span className="mcat-label">Чек-лист по умолчанию</span>
                <StyledDropdown
                  value={defaultPreset}
                  onChange={setDefaultPreset}
                  className="mads-select"
                  options={PRESET_OPTIONS}
                />
              </div>
              <label>
                <span className="mcat-label">Средний чек, ₸</span>
                <input
                  type="number"
                  min={0}
                  step={1000}
                  className="mcat-input"
                  value={defaultDealKzt}
                  onChange={(e) => setDefaultDealKzt(e.target.value)}
                  placeholder="250000"
                />
              </label>
              <label>
                <span className="mcat-label">Домены записей через запятую</span>
                <input
                  type="text"
                  className="mcat-input"
                  value={allowedHostsText}
                  onChange={(e) => setAllowedHostsText(e.target.value)}
                  placeholder="bitrix24.kz, amocrm.ru"
                />
              </label>
            </div>
          </div>

          <div className="maudit-block">
            <h3>Уведомления руководителю в Telegram</h3>
            {loaded && !telegramBotConfigured && (
              <p className="maudit-hint is-warn">Бот не подключён на сервере (ADMIN_BOT_TOKEN)</p>
            )}
            <div className="maudit-row">
              <label className="mteam-check">
                <input
                  type="checkbox"
                  checked={telegramAlertsEnabled}
                  onChange={(e) => setTelegramAlertsEnabled(e.target.checked)}
                />
                Сообщать о слабом звонке
              </label>
              <label className="mteam-check">
                <input
                  type="checkbox"
                  checked={dailyDigestEnabled}
                  onChange={(e) => setDailyDigestEnabled(e.target.checked)}
                />
                Присылать сводку каждый день
              </label>
            </div>
            <div className="maudit-fields">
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
              <label>
                <span className="mcat-label">Слабый звонок, балл ниже</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  className="mcat-input"
                  value={alertScoreThreshold}
                  onChange={(e) => setAlertScoreThreshold(e.target.value)}
                />
              </label>
              <label>
                <span className="mcat-label">Время сводки</span>
                <input
                  type="time"
                  className="mcat-input"
                  value={dailyDigestTime}
                  onChange={(e) => setDailyDigestTime(e.target.value)}
                />
              </label>
              <div>
                <span className="mcat-label">Часовой пояс</span>
                <StyledDropdown
                  value={dailyDigestTimezone}
                  onChange={setDailyDigestTimezone}
                  className="mads-select"
                  options={TIMEZONE_OPTIONS}
                />
              </div>
            </div>
            {config?.lastDailyDigestDate && (
              <p className="maudit-hint">Последняя сводка: {config.lastDailyDigestDate}</p>
            )}
            <div className="maudit-row">
              <button
                type="button"
                disabled={saving || !loaded}
                onClick={() => handleSave(false)}
                className="mcat-btn mcat-btn--primary"
              >
                {saving ? "Сохраняем…" : "Сохранить настройки"}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => runAction("send_digest")}
                className="mcat-btn mcat-btn--quiet"
              >
                <Send size={16} aria-hidden="true" />
                {busyAction === "send_digest" ? "Отправляем…" : "Отправить сводку за сутки"}
              </button>
            </div>
          </div>

          <div className="maudit-block">
            <h3>Пример подключения</h3>
            <div className="maudit-row maudit-row--between">
              <div className="mcat-tabs" role="group" aria-label="Система">
                {(
                  [
                    ["generic", "JSON"],
                    ["bitrix24", "Bitrix24"],
                    ["amocrm", "amoCRM"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="mcat-tab"
                    aria-pressed={snippetTab === key}
                    onClick={() => setSnippetTab(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => copyValue("snippet", snippetText)}
                className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              >
                {copiedKey === "snippet" ? <Check size={15} /> : <Copy size={15} />}
                Копировать
              </button>
            </div>
            <pre className="maudit-code" tabIndex={0}>
              {snippetText}
            </pre>
          </div>
        </>
      )}
    </div>
  );
}
