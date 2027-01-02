"use client";

import { useCallback, useEffect, useState } from "react";
import AdsNote from "@/components/ads/AdsNote";
import StyledDropdown from "@/components/StyledDropdown";
import { adminRequest, errorText } from "@/lib/admin-request";
import {
  REPORT_DAYS,
  adsServiceError,
  TIMEZONES,
  parseCron,
  toCron,
  type AdsSettings,
  type TelegramInfo,
} from "@/lib/ads-settings";

type Form = {
  timezone: string;
  rnpTime: string;
  alerts: string;
  reportDay: string;
  reportTime: string;
  chat: string;
};
type Loaded = { settings: AdsSettings; telegram: TelegramInfo | null };
type Message = { tone: "ok" | "error"; text: string };

const toForm = (s: AdsSettings): Form => {
  const report = parseCron(s.report_cron, true);
  return {
    timezone: s.timezone,
    rnpTime: parseCron(s.rnp_cron, false)?.time ?? "",
    alerts: String(s.alerts_interval_minutes),
    reportDay: report?.day ?? "mon",
    reportTime: report?.time ?? "",
    chat: s.telegram_default_chat_id ?? "",
  };
};

function telegramLabel(info: TelegramInfo | null): string {
  if (!info) return "Статус бота неизвестен";
  if (!info.configured) return "Бот не подключён: на сервере не задан TELEGRAM_BOT_TOKEN";
  if (!info.ok) return info.error ? adsServiceError(200, info.error) : "Telegram не принял токен бота";
  return `Бот подключён: ${info.username ? `@${info.username}` : info.first_name || "без имени"}`;
}

/** Расписание задач, часовой пояс и чат Telegram. Одни на весь сервис рекламы. */
export default function AdsSettings({ workspaceId, onSaved }: { workspaceId: string; onSaved: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [testMessage, setTestMessage] = useState<Message | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await adminRequest<Loaded>(
        `/api/ads/settings?workspaceId=${encodeURIComponent(workspaceId)}`,
        {
          login: true,
        }
      );
      setLoaded(data);
      setForm(toForm(data.settings));
    } catch (error) {
      setLoadError(errorText(error));
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!loaded || !form) {
    return (
      <div className="mads-body">
        {loadError ? (
          <div className="mads-card mads-empty">
            <p role="alert">{loadError}</p>
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet"
              onClick={() => {
                setLoadError("");
                void load();
              }}
            >
              Повторить
            </button>
          </div>
        ) : (
          <div className="mads-skeleton" role="status" aria-label="Загружаю настройки" />
        )}
      </div>
    );
  }

  const saved = toForm(loaded.settings);
  const dirty = JSON.stringify(saved) !== JSON.stringify(form);
  const set = (patch: Partial<Form>) => {
    setForm({ ...form, ...patch });
    setMessage(null);
  };
  const zones = TIMEZONES.some((z) => z.value === loaded.settings.timezone)
    ? TIMEZONES
    : [{ value: loaded.settings.timezone, label: loaded.settings.timezone }, ...TIMEZONES];

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!dirty || busy) return;
    setBusy("save");
    setMessage(null);
    try {
      const reportChanged = form.reportTime !== saved.reportTime || form.reportDay !== saved.reportDay;
      const data = await adminRequest<{ settings: AdsSettings }>("/api/ads/settings", {
        method: "POST",
        login: true,
        json: {
          workspaceId,
          timezone: form.timezone,
          // Расписание, заданное вручную на сервере, меняем только если его правили в форме
          rnp_cron:
            form.rnpTime && form.rnpTime !== saved.rnpTime ? toCron(form.rnpTime) : loaded.settings.rnp_cron,
          report_cron:
            form.reportTime && reportChanged
              ? toCron(form.reportTime, form.reportDay)
              : loaded.settings.report_cron,
          alerts_interval_minutes: Number(form.alerts),
          telegram_default_chat_id: form.chat.trim(),
        },
      });
      setLoaded({ ...loaded, settings: data.settings });
      setForm(toForm(data.settings));
      setMessage({ tone: "ok", text: "Настройки сохранены" });
      onSaved();
    } catch (error) {
      setMessage({ tone: "error", text: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setTestMessage(null);
    try {
      await adminRequest("/api/ads/telegram-test", {
        method: "POST",
        login: true,
        json: { workspaceId, chat_id: form.chat.trim() },
      });
      setTestMessage({ tone: "ok", text: "Сообщение отправлено, проверьте чат" });
    } catch (error) {
      setTestMessage({ tone: "error", text: errorText(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <form className="mads-body mads-settings" onSubmit={(event) => void save(event)}>
      {loaded.settings.scheduler_enabled === false && (
        <AdsNote tone="error">
          Расписание на сервере выключено (SCHEDULER_ENABLED). Задачи запускаются только вручную.
        </AdsNote>
      )}
      <section className="mads-card">
        <h2 className="mads-h">Расписание</h2>
        <div className="mcat-form__grid">
          <div className="is-full">
            <span className="mcat-label">Часовой пояс</span>
            <StyledDropdown
              value={form.timezone}
              onChange={(timezone) => set({ timezone })}
              className="mads-select mads-form-select"
              options={zones}
            />
          </div>
          <label>
            <span className="mcat-label">Обновлять РНП каждый день в</span>
            <input
              type="time"
              required={Boolean(saved.rnpTime)}
              value={form.rnpTime}
              onChange={(e) => set({ rnpTime: e.target.value })}
              className="mcat-input"
            />
            {!saved.rnpTime && <small>Сейчас своё расписание: {loaded.settings.rnp_cron}</small>}
          </label>
          <label>
            <span className="mcat-label">Проверять алерты каждые, минут</span>
            <input
              type="number"
              required
              min={1}
              max={1440}
              step={1}
              value={form.alerts}
              onChange={(e) => set({ alerts: e.target.value })}
              className="mcat-input"
            />
          </label>
          <div>
            <span className="mcat-label">Недельный отчёт, день</span>
            <StyledDropdown
              value={form.reportDay}
              onChange={(reportDay) => set({ reportDay })}
              className="mads-select mads-form-select"
              options={REPORT_DAYS}
            />
          </div>
          <label>
            <span className="mcat-label">Недельный отчёт, время</span>
            <input
              type="time"
              required={Boolean(saved.reportTime) || form.reportDay !== saved.reportDay}
              value={form.reportTime}
              onChange={(e) => set({ reportTime: e.target.value })}
              className="mcat-input"
            />
            {!saved.reportTime && <small>Сейчас своё расписание: {loaded.settings.report_cron}</small>}
          </label>
        </div>
      </section>

      <section className="mads-card">
        <h2 className="mads-h">Telegram</h2>
        <p>{telegramLabel(loaded.telegram)}</p>
        <div className="mads-settings__chat">
          <label>
            <span className="mcat-label">ID чата по умолчанию</span>
            <input
              value={form.chat}
              placeholder="-1001234567890"
              onChange={(e) => {
                set({ chat: e.target.value });
                setTestMessage(null);
              }}
              className="mcat-input"
            />
          </label>
          <button
            type="button"
            className="mcat-btn mcat-btn--quiet"
            disabled={busy !== null || !form.chat.trim() || loaded.telegram?.configured === false}
            onClick={() => void test()}
          >
            {busy === "test" ? "Отправляю" : "Проверить"}
          </button>
        </div>
        <p className="mads-foot">Сюда приходят алерты и отчёты проектов, у которых не указан свой чат.</p>
        {testMessage && <AdsNote tone={testMessage.tone}>{testMessage.text}</AdsNote>}
      </section>

      <div className="mads-settings__save">
        <button type="submit" className="mcat-btn mcat-btn--primary" disabled={!dirty || busy !== null}>
          {busy === "save" ? "Сохраняю" : "Сохранить"}
        </button>
        {dirty && (
          <button
            type="button"
            className="mcat-btn mcat-btn--quiet"
            disabled={busy !== null}
            onClick={() => {
              setForm(saved);
              setMessage(null);
            }}
          >
            Отменить
          </button>
        )}
        {message && <AdsNote tone={message.tone}>{message.text}</AdsNote>}
      </div>
    </form>
  );
}
