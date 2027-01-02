"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Send, Trash2 } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import { LoadFailed, NumberInput, SaveRow } from "@/components/agent/AgentControls";
import StyledDropdown from "@/components/StyledDropdown";
import { adminRequest, errorText } from "@/lib/admin-request";
import { LLM_MODEL_OPTIONS } from "@/lib/llm-models";

type Recipient = {
  telegramChatId: string;
  name: string;
  role: "OWNER" | "ROP";
  alertsEnabled: boolean;
  reportEnabled: boolean;
};
type Manager = { amoUserId: number; name: string; isExcluded: boolean };
type MinuteKey = "alertNewMin" | "alertOtherMin" | "alertEscalationMin" | "normFirstMin" | "normOtherMin";
type Settings = Record<MinuteKey, number> & {
  timezone: string;
  workHours: Record<string, { start: string; end: string } | null>;
  holidays: string[];
  reportTime: string;
  evalModel: string;
  dailyLlmBudgetUsd: number;
  showClientSnippet: boolean;
};
type Reply = {
  enabled?: boolean;
  settings?: Settings;
  recipients?: Recipient[];
  managers?: Manager[];
  allowlistChatIds?: string[];
};
type Form = { settings: Settings; holidays: string; recipients: Recipient[]; managers: Manager[] };

const API = "/api/admin/analytics/settings";
const DAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const MINUTES: Array<[MinuteKey, string]> = [
  ["alertNewMin", "Сигнал: нет ответа новому, мин"],
  ["alertOtherMin", "Сигнал: нет ответа остальным, мин"],
  ["alertEscalationMin", "Сообщить руководителю через, мин"],
  ["normFirstMin", "Норма первого ответа, мин"],
  ["normOtherMin", "Норма остальных ответов, мин"],
];

const formOf = (data: Reply): Form | null =>
  data.settings
    ? {
        settings: { ...data.settings, workHours: data.settings.workHours ?? {} },
        holidays: (Array.isArray(data.settings.holidays) ? data.settings.holidays : []).join(", "),
        recipients: data.recipients ?? [],
        managers: data.managers ?? [],
      }
    : null;
const splitDates = (text: string) => text.split(/[,;\s]+/).filter(Boolean);

/** Что мешает сохранить. Сервер молча заменил бы такие значения своими. */
function problemOf({ settings, holidays, recipients }: Form): string | null {
  const badDate = splitDates(holidays).find((d) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return true;
    const date = new Date(`${d}T00:00:00Z`);
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== d;
  });
  if (badDate) return `Дата «${badDate}» не подходит. Нужно так: 2027-01-01.`;
  if (MINUTES.some(([key]) => !(settings[key] >= 1))) return "Заполните все минуты числами от 1.";
  if (!settings.reportTime) return "Укажите время отчёта.";
  if (Object.values(settings.workHours).some((day) => day && (!day.start || !day.end))) {
    return "Укажите начало и конец каждого рабочего дня.";
  }
  if (!(settings.dailyLlmBudgetUsd >= 0)) return "Укажите дневной лимит расходов.";
  const ids = recipients.map((r) => r.telegramChatId.trim());
  if (ids.some((id) => !id)) return "Укажите Telegram ID каждого получателя.";
  if (new Set(ids).size !== ids.length) return "Один Telegram ID указан дважды.";
  return null;
}

export default function AdminAnalyticsSettings() {
  const [state, setState] = useState<"loading" | "off" | "on">("loading");
  const [saved, setSaved] = useState<Form | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [allowlist, setAllowlist] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [testChatId, setTestChatId] = useState("");

  const load = useCallback(async () => {
    try {
      const data = await adminRequest<Reply>(API);
      const next = data.enabled ? formOf(data) : null;
      setSaved(next);
      setForm(next);
      setAllowlist(data.allowlistChatIds ?? []);
      setTestChatId((now) => now || next?.recipients[0]?.telegramChatId || "");
      setState(next ? "on" : "off");
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка при открытии
    void load();
  }, [load]);

  if (loadError) {
    return (
      <section className="mteam-card">
        <LoadFailed
          what="Не удалось загрузить контроль менеджеров."
          error={loadError}
          onRetry={() => {
            setLoadError(null);
            void load();
          }}
        />
      </section>
    );
  }
  if (state !== "on" || !form || !saved) return null;

  const { settings, recipients, managers } = form;
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const patch = (next: Partial<Form>) => {
    setNote(null);
    setForm({ ...form, ...next });
  };
  const set = (next: Partial<Settings>) => patch({ settings: { ...settings, ...next } });
  const setDay = (id: string, day: { start: string; end: string } | null) =>
    set({ workHours: { ...settings.workHours, [id]: day } });
  const setRecipient = (index: number, next: Partial<Recipient>) =>
    patch({ recipients: recipients.map((r, i) => (i === index ? { ...r, ...next } : r)) });
  const addRecipient = (telegramChatId: string) =>
    patch({
      recipients: [
        ...recipients,
        { telegramChatId, name: "", role: "OWNER", alertsEnabled: true, reportEnabled: true },
      ],
    });
  const free = allowlist.filter((id) => !recipients.some((r) => r.telegramChatId === id));

  async function run(kind: "save" | "test", action: () => Promise<string>) {
    setBusy(kind);
    setNote(null);
    try {
      setNote({ tone: "ok", text: await action() });
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  const save = () => {
    const problem = problemOf(form);
    if (problem) {
      setNote({ tone: "error", text: problem });
      return;
    }
    void run("save", async () => {
      const data = await adminRequest<Reply>(API, {
        method: "PUT",
        json: {
          ...settings,
          holidays: splitDates(form.holidays),
          recipients,
          excludedManagerIds: managers.filter((m) => m.isExcluded).map((m) => m.amoUserId),
        },
      });
      const next = formOf(data) ?? form;
      setSaved(next);
      setForm(next);
      return "Сохранено, уже действует.";
    });
  };

  return (
    <section className="mteam-card maudit-stack">
      <div>
        <h2>Контроль менеджеров</h2>
        <p className="mteam-sub">Когда слать сигналы о долгом ответе и кому отправлять отчёт.</p>
      </div>

      <fieldset disabled={busy !== null} className="maudit-stack">
        <div>
          <span className="mcat-label">Рабочие часы</span>
          <div className="magent-days">
            {DAYS.map((label, index) => {
              const id = String(index + 1);
              const day = settings.workHours[id];
              return (
                <div key={id} className="magent-day">
                  <label className="mteam-check">
                    <input
                      type="checkbox"
                      checked={Boolean(day)}
                      onChange={(e) => setDay(id, e.target.checked ? { start: "09:00", end: "19:00" } : null)}
                    />
                    {label}
                  </label>
                  {day ? (
                    <>
                      <input
                        type="time"
                        aria-label={`${label}, начало`}
                        value={day.start}
                        onChange={(e) => setDay(id, { ...day, start: e.target.value })}
                        className="mcat-input"
                      />
                      <input
                        type="time"
                        aria-label={`${label}, конец`}
                        value={day.end}
                        onChange={(e) => setDay(id, { ...day, end: e.target.value })}
                        className="mcat-input"
                      />
                    </>
                  ) : (
                    <span className="maudit-hint">Выходной</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="maudit-fields maudit-fields--wide">
          <div>
            <label className="mcat-label" htmlFor="an-timezone">
              Часовой пояс
            </label>
            <input
              id="an-timezone"
              value={settings.timezone}
              placeholder="Asia/Almaty"
              onChange={(e) => set({ timezone: e.target.value })}
              className="mcat-input"
            />
          </div>
          <div>
            <label className="mcat-label" htmlFor="an-holidays">
              Нерабочие даты через запятую
            </label>
            <input
              id="an-holidays"
              value={form.holidays}
              placeholder="2027-01-01, 2027-01-02"
              onChange={(e) => patch({ holidays: e.target.value })}
              className="mcat-input"
            />
          </div>
        </div>

        <div className="maudit-fields">
          {MINUTES.map(([key, label]) => (
            <NumberField
              key={key}
              id={`an-${key}`}
              label={label}
              value={settings[key]}
              onChange={(n) => set({ [key]: n })}
            />
          ))}
          <div>
            <label className="mcat-label" htmlFor="an-report">
              Время отчёта
            </label>
            <input
              id="an-report"
              type="time"
              value={settings.reportTime}
              onChange={(e) => set({ reportTime: e.target.value })}
              className="mcat-input"
            />
          </div>
        </div>

        <div className="maudit-fields maudit-fields--wide">
          <div>
            <span className="mcat-label">Модель для оценки переписки</span>
            <StyledDropdown
              className="mads-select"
              disabled={busy !== null}
              value={settings.evalModel}
              options={LLM_MODEL_OPTIONS.map((m) => ({ value: m.id, label: m.label }))}
              onChange={(evalModel) => set({ evalModel })}
            />
          </div>
          <NumberField
            id="an-budget"
            label="Лимит на AI в день, $"
            step="0.1"
            value={settings.dailyLlmBudgetUsd}
            onChange={(n) => set({ dailyLlmBudgetUsd: n })}
          />
        </div>
        <label className="mteam-check">
          <input
            type="checkbox"
            checked={settings.showClientSnippet}
            onChange={(e) => set({ showClientSnippet: e.target.checked })}
          />
          Показывать в сигнале, что написал клиент
        </label>

        <div className="maudit-block">
          <h3>Кому отправлять</h3>
          {recipients.map((row, index) => (
            <div key={index} className="magent-recipient">
              <div>
                <label className="mcat-label" htmlFor={`an-id-${index}`}>
                  Telegram ID
                </label>
                <input
                  id={`an-id-${index}`}
                  value={row.telegramChatId}
                  onChange={(e) => setRecipient(index, { telegramChatId: e.target.value })}
                  className="mcat-input"
                />
              </div>
              <div>
                <label className="mcat-label" htmlFor={`an-name-${index}`}>
                  Имя
                </label>
                <input
                  id={`an-name-${index}`}
                  value={row.name}
                  onChange={(e) => setRecipient(index, { name: e.target.value })}
                  className="mcat-input"
                />
              </div>
              <div>
                <span className="mcat-label">Роль</span>
                <StyledDropdown
                  className="mads-select"
                  disabled={busy !== null}
                  value={row.role}
                  options={[
                    { value: "OWNER", label: "Владелец" },
                    { value: "ROP", label: "Руководитель продаж" },
                  ]}
                  onChange={(role) => setRecipient(index, { role: role as Recipient["role"] })}
                />
              </div>
              <div className="maudit-row">
                <label className="mteam-check">
                  <input
                    type="checkbox"
                    checked={row.alertsEnabled}
                    onChange={(e) => setRecipient(index, { alertsEnabled: e.target.checked })}
                  />
                  Сигналы
                </label>
                <label className="mteam-check">
                  <input
                    type="checkbox"
                    checked={row.reportEnabled}
                    onChange={(e) => setRecipient(index, { reportEnabled: e.target.checked })}
                  />
                  Отчёт
                </label>
                <button
                  type="button"
                  className="magent-icon mteam-danger"
                  title="Убрать"
                  aria-label={`Убрать получателя ${row.name || row.telegramChatId || index + 1}`}
                  onClick={() => patch({ recipients: recipients.filter((_, i) => i !== index) })}
                >
                  <Trash2 size={17} aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
          <div className="maudit-row">
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              onClick={() => addRecipient("")}
            >
              <Plus size={15} aria-hidden="true" /> Получатель
            </button>
            {free.map((id) => (
              <button
                key={id}
                type="button"
                className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                title="Telegram ID администратора"
                onClick={() => addRecipient(id)}
              >
                <Plus size={15} aria-hidden="true" /> {id}
              </button>
            ))}
          </div>
        </div>

        {managers.length > 0 && (
          <div className="maudit-block">
            <div>
              <h3>Не проверять</h3>
              <p className="maudit-hint">Эти менеджеры не попадут в сигналы и отчёт.</p>
            </div>
            <div className="maudit-row">
              {managers.map((m) => (
                <label key={m.amoUserId} className="mteam-check">
                  <input
                    type="checkbox"
                    checked={m.isExcluded}
                    onChange={(e) =>
                      patch({
                        managers: managers.map((row) =>
                          row.amoUserId === m.amoUserId ? { ...row, isExcluded: e.target.checked } : row
                        ),
                      })
                    }
                  />
                  {m.name}
                </label>
              ))}
            </div>
          </div>
        )}
      </fieldset>

      {note && <AdsNote tone={note.tone}>{note.text}</AdsNote>}
      <SaveRow
        dirty={dirty}
        saving={busy === "save"}
        onSave={save}
        onCancel={() => {
          setForm(saved);
          setNote(null);
        }}
      />

      <div className="maudit-block">
        <div>
          <label className="mcat-label" htmlFor="an-test">
            Прислать пробный отчёт на Telegram ID
          </label>
          <div className="maudit-line magent-line">
            <input
              id="an-test"
              value={testChatId}
              onChange={(e) => setTestChatId(e.target.value)}
              className="mcat-input"
            />
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet"
              disabled={busy !== null || !testChatId.trim()}
              onClick={() =>
                void run("test", async () => {
                  await adminRequest("/api/admin/analytics/test-report", {
                    method: "POST",
                    json: { chatId: testChatId.trim() },
                  });
                  return "Пробный отчёт отправлен.";
                })
              }
            >
              <Send size={16} aria-hidden="true" /> {busy === "test" ? "Отправляем…" : "Отправить"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function NumberField({
  id,
  label,
  value,
  step,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  step?: string;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <label className="mcat-label" htmlFor={id}>
        {label}
      </label>
      <NumberInput id={id} step={step} value={value} onChange={onChange} />
    </div>
  );
}
