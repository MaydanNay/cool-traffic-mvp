"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ArrowRight, Check, Moon, Sun } from "lucide-react";
import AdminAnalyticsSettings from "@/components/AdminAnalyticsSettings";
import AdminKeywords from "@/components/AdminKeywords";
import AdsNote from "@/components/ads/AdsNote";
import { LoadFailed, Switch } from "@/components/agent/AgentControls";
import ChannelDialog, { type ChannelDraft, type ChannelStatus } from "@/components/agent/ChannelDialog";
import { CHANNELS, type Channel, type ChannelFlag, type ChannelId } from "@/components/agent/channels";
import IntegrationLogo from "@/components/catalog/IntegrationLogo";
import { adminRequest, errorText } from "@/lib/admin-request";
import { DEFAULT_WELCOME_MESSAGE } from "@/lib/agent-settings-defaults";
import { LLM_MODEL_OPTIONS, normalizeLlmModel, type LlmModelId } from "@/lib/llm-models";
import { applyClientUiTheme, getClientUiTheme, UI_THEME_EVENT, type UiTheme } from "@/lib/ui-theme";

type Settings = Record<ChannelFlag, boolean> & {
  instagramDirectEnabled: boolean;
  instagramCommentsEnabled: boolean;
  llmModel: LlmModelId;
  welcomeMessage: string;
};
type SettingsReply = {
  settings?: Partial<Settings>;
  providers?: { openaiConfigured?: boolean; anthropicConfigured?: boolean };
};
/** undefined: ещё проверяем, null: проверить не удалось */
type Statuses = Partial<Record<ChannelId, ChannelStatus | null>>;
type Drafts = Partial<Record<ChannelId, ChannelDraft>>;

const settingsOf = (s: Partial<Settings> = {}): Settings => ({
  salesEnabled: Boolean(s.salesEnabled),
  instagramEnabled: Boolean(s.instagramEnabled),
  instagramDirectEnabled: s.instagramDirectEnabled !== false,
  instagramCommentsEnabled: Boolean(s.instagramCommentsEnabled),
  threadsEnabled: Boolean(s.threadsEnabled),
  whatsappEnabled: Boolean(s.whatsappEnabled),
  wazzupEnabled: Boolean(s.wazzupEnabled),
  llmModel: normalizeLlmModel(s.llmModel),
  welcomeMessage: s.welcomeMessage || DEFAULT_WELCOME_MESSAGE,
});

const statusOf = (raw: unknown): ChannelStatus => {
  const s = (raw ?? {}) as Partial<ChannelStatus>;
  return {
    ...s,
    ready: Boolean(s.ready),
    missing: Array.isArray(s.missing) ? s.missing : [],
    fields: Array.isArray(s.fields) ? s.fields : [],
  };
};

function describe(id: ChannelId, status: ChannelStatus | null | undefined, settings: Settings): string {
  if (status === undefined) return "Проверяем…";
  if (status === null) return "Не удалось проверить";
  if (id === "telegram") {
    if (status.ready) {
      return (
        [status.botName, status.botUsername && `@${status.botUsername}`].filter(Boolean).join(", ") ||
        "Бот подключён"
      );
    }
    return status.fields.some((f) => f.configured)
      ? "Telegram не принял токен, проверьте его"
      : "Нужен токен бота";
  }
  if (!status.ready) {
    if (id === "wazzup") return "Нет ключей на сервере";
    return status.missing.length ? `Не заполнено полей: ${status.missing.length}` : "Нужно заполнить данные";
  }
  if (id === "instagram") {
    const parts = [
      settings.instagramDirectEnabled && "личные сообщения",
      settings.instagramCommentsEnabled && "комментарии",
    ].filter(Boolean);
    return parts.length ? `Отвечает: ${parts.join(" и ")}` : "Ответы выключены в настройках канала";
  }
  return "Данные готовы";
}

/** ai: каналы и модель на странице «AI-продавец». system: страница «Настройки». */
export default function AdminConsultantSettings({
  section,
  revision = 0,
}: {
  section: "ai" | "system";
  /** Меняется, когда те же настройки сохранили в соседнем блоке */
  revision?: number;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [providers, setProviders] = useState<SettingsReply["providers"]>();
  const [statuses, setStatuses] = useState<Statuses>({});
  const [saved, setSaved] = useState<Drafts>({});
  const [drafts, setDrafts] = useState<Drafts>({});
  const [welcome, setWelcome] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<ChannelId | null>(null);

  const channels = section === "ai" ? CHANNELS : CHANNELS.filter((c) => c.id === "telegram");

  const loadSettings = useCallback(async () => {
    try {
      const data = await adminRequest<SettingsReply>("/api/admin/agent-settings", { login: true });
      setSettings(settingsOf(data.settings));
      setProviders(data.providers);
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);

  const applyStatus = (id: ChannelId, raw: unknown, values: ChannelDraft | null) => {
    setStatuses((prev) => ({ ...prev, [id]: statusOf(raw) }));
    if (values) {
      setSaved((prev) => ({ ...prev, [id]: values }));
      setDrafts((prev) => ({ ...prev, [id]: values }));
    }
  };

  const loadStatus = useCallback(async (id: ChannelId) => {
    setStatuses((prev) => ({ ...prev, [id]: undefined }));
    try {
      const data = await adminRequest<{ values?: ChannelDraft } & Record<string, unknown>>(
        `/api/admin/${id}`
      );
      applyStatus(id, data[id], data.values ?? {});
    } catch {
      setStatuses((prev) => ({ ...prev, [id]: null }));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка при открытии
    void loadSettings();
  }, [loadSettings, revision]);

  useEffect(() => {
    // Каналы проверяются отдельно: Telegram отвечает медленно и не должен держать страницу
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка при открытии
    for (const { id } of section === "ai" ? CHANNELS : CHANNELS.slice(0, 1)) void loadStatus(id);
  }, [loadStatus, section]);

  /** Отправляем только изменённое, чтобы не затереть правки с других страниц. */
  async function save(patch: Partial<Settings>) {
    const data = await adminRequest<SettingsReply>("/api/admin/agent-settings", {
      method: "PUT",
      json: patch,
      login: true,
    });
    setSettings(settingsOf(data.settings));
  }

  async function change(patch: Partial<Settings>) {
    if (!settings) return;
    const before = settings;
    setSaving(true);
    setError(null);
    setSettings({ ...settings, ...patch });
    try {
      await save(patch);
    } catch (e) {
      setSettings(before);
      setError(`Не сохранилось. ${errorText(e)}`);
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    if (loadError) {
      return (
        <section className="mteam-card">
          <LoadFailed
            what="Не удалось загрузить настройки."
            error={loadError}
            onRetry={() => {
              setLoadError(null);
              void loadSettings();
            }}
          />
        </section>
      );
    }
    return <div className="mads-skeleton" role="status" aria-label="Загружаем настройки" />;
  }

  const current = channels.find((c) => c.id === open);
  const currentStatus = open && statuses[open];
  const keyReady = (provider: "OpenAI" | "Anthropic") =>
    Boolean(provider === "OpenAI" ? providers?.openaiConfigured : providers?.anthropicConfigured);
  const model = LLM_MODEL_OPTIONS.find((m) => m.id === settings.llmModel);

  const channelRow = (channel: Channel) => {
    const status = statuses[channel.id];
    const enabled = settings[channel.flag];
    return (
      <li key={channel.id} className="magent-channel">
        <span className="magent-logo">
          <IntegrationLogo id={channel.id} size={24} />
        </span>
        <div className="magent-channel__text">
          <strong>{section === "ai" ? channel.title : "Telegram-бот"}</strong>
          <p className={`maudit-hint ${status && !status.ready ? "is-warn" : ""}`}>
            {describe(channel.id, status, settings)}
          </p>
        </div>
        <div className="magent-channel__side">
          {status === null ? (
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              onClick={() => void loadStatus(channel.id)}
            >
              Проверить
            </button>
          ) : (
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet mcat-btn--sm"
              disabled={!status}
              aria-label={`${status?.ready ? "Настроить" : "Подключить"} ${channel.title}`}
              onClick={() => setOpen(channel.id)}
            >
              {status?.ready ? "Настроить" : "Подключить"}
            </button>
          )}
          <Switch
            checked={enabled}
            disabled={saving || (!enabled && !status?.ready)}
            label={`Канал ${channel.title}`}
            title={!enabled && status && !status.ready ? "Сначала заполните данные" : undefined}
            onChange={(next) => void change({ [channel.flag]: next })}
          />
        </div>
      </li>
    );
  };

  return (
    <>
      <section className="mteam-card maudit-stack">
        <div>
          <h2>{section === "ai" ? "Каналы" : "Основное"}</h2>
          {section === "ai" && <p className="mteam-sub">Где AI отвечает клиентам.</p>}
        </div>
        {error && <AdsNote tone="error">{error}</AdsNote>}
        <ul className="magent-channels">
          {channels.map(channelRow)}
          {section === "system" && (
            <>
              <li className="magent-channel">
                <div className="magent-channel__text">
                  <strong>Интеграции</strong>
                  <p className="maudit-hint">amoCRM, Битрикс24, заявки с сайтов, Google Календарь</p>
                </div>
                <Link href="/integrations" className="mcat-btn mcat-btn--quiet mcat-btn--sm">
                  Открыть <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </li>
              <ThemeRow />
            </>
          )}
        </ul>
      </section>

      {section === "ai" && (
        <section className="mteam-card maudit-stack">
          <div>
            <h2>Модель</h2>
            <p className="mteam-sub">Какая нейросеть пишет ответы.</p>
          </div>
          <div className="magent-models" role="group" aria-label="Модель">
            {LLM_MODEL_OPTIONS.map((option) => {
              const active = option.id === settings.llmModel;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={active}
                  disabled={saving}
                  className="magent-model"
                  onClick={() => !active && void change({ llmModel: option.id })}
                >
                  <span>
                    <strong>{option.label}</strong>
                    {active && <Check size={16} aria-hidden="true" />}
                  </span>
                  <small>
                    {option.provider}, {option.hint}
                  </small>
                  {!keyReady(option.provider) && <small className="is-mid">Нет ключа на сервере</small>}
                </button>
              );
            })}
          </div>
          {model && !keyReady(model.provider) && (
            <p className="maudit-hint is-warn">
              AI не сможет отвечать: на сервере не задан{" "}
              <code>{model.provider === "OpenAI" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY"}</code>.
            </p>
          )}
        </section>
      )}

      {section === "system" && (
        <>
          <AdminAnalyticsSettings />
          <AdminKeywords />
        </>
      )}

      {current && currentStatus && (
        <ChannelDialog
          key={current.id}
          channel={current}
          status={currentStatus}
          draft={drafts[current.id] ?? {}}
          saved={saved[current.id] ?? {}}
          onDraft={(draft) => setDrafts((prev) => ({ ...prev, [current.id]: draft }))}
          onStatus={(status, values) => applyStatus(current.id, status, values)}
          onClose={() => setOpen(null)}
          instagram={
            current.id === "instagram"
              ? {
                  enabled: settings.instagramEnabled,
                  direct: settings.instagramDirectEnabled,
                  comments: settings.instagramCommentsEnabled,
                  busy: saving,
                  error,
                  onChange: (patch) => void change(patch),
                }
              : undefined
          }
          welcome={
            current.id === "telegram"
              ? {
                  value: welcome ?? settings.welcomeMessage,
                  dirty: welcome !== null && welcome !== settings.welcomeMessage,
                  onChange: setWelcome,
                  onCancel: () => setWelcome(null),
                  onSave: async () => {
                    await save({ welcomeMessage: welcome ?? settings.welcomeMessage });
                    setWelcome(null);
                  },
                }
              : undefined
          }
        />
      )}
    </>
  );
}

function subscribeUiTheme(onStoreChange: () => void) {
  window.addEventListener(UI_THEME_EVENT, onStoreChange);
  return () => window.removeEventListener(UI_THEME_EVENT, onStoreChange);
}

function ThemeRow() {
  const theme = useSyncExternalStore<UiTheme>(subscribeUiTheme, getClientUiTheme, () => "light");

  return (
    <li className="magent-channel">
      <div className="magent-channel__text">
        <strong>Оформление</strong>
        <p className="maudit-hint">Светлая или тёмная тема для CRM и остальных разделов</p>
      </div>
      <div className="mcat-tabs magent-theme-tabs" role="group" aria-label="Тема оформления">
        {(
          [
            ["light", "День", Sun],
            ["dark", "Ночь", Moon],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            className="mcat-tab"
            title={label}
            aria-label={label}
            aria-pressed={theme === id}
            onClick={() => applyClientUiTheme(id)}
          >
            <Icon size={16} aria-hidden="true" />
          </button>
        ))}
      </div>
    </li>
  );
}
