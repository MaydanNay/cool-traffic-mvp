"use client";

import { useState } from "react";
import { ArrowLeft, Check, Copy, Eye, EyeOff, LoaderCircle } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import AgentDialog, { useCopy } from "@/components/agent/AgentDialog";
import { SaveRow, Switch } from "@/components/agent/AgentControls";
import type { Channel, ChannelField } from "@/components/agent/channels";
import { adminRequest, errorText } from "@/lib/admin-request";
import { MAX_WELCOME_CHARS } from "@/lib/agent-settings-defaults";

export type ChannelStatus = {
  ready: boolean;
  missing: string[];
  webhookUrl?: string;
  fields: Array<{ key: string; label: string; configured: boolean }>;
  botUsername?: string | null;
  botName?: string | null;
};
export type ChannelDraft = Record<string, string>;
type ChannelReply = { values?: ChannelDraft; verifyToken?: string } & Record<string, unknown>;
type Note = { tone: "ok" | "error"; text: string } | null;

export default function ChannelDialog({
  channel,
  status,
  draft,
  saved,
  instagram,
  welcome,
  onDraft,
  onStatus,
  onClose,
}: {
  channel: Channel;
  status: ChannelStatus;
  draft: ChannelDraft;
  saved: ChannelDraft;
  /** Что отвечать в Instagram. Только для этого канала. */
  instagram?: {
    enabled: boolean;
    direct: boolean;
    comments: boolean;
    busy: boolean;
    error: string | null;
    onChange: (patch: { instagramDirectEnabled?: boolean; instagramCommentsEnabled?: boolean }) => void;
  };
  /** Приветствие на /start. Только для Telegram. */
  welcome?: {
    value: string;
    dirty: boolean;
    onChange: (text: string) => void;
    onCancel: () => void;
    onSave: () => Promise<void>;
  };
  onDraft: (draft: ChannelDraft) => void;
  onStatus: (status: ChannelStatus, values: ChannelDraft | null) => void;
  onClose: () => void;
}) {
  const [guide, setGuide] = useState(false);
  const [busy, setBusy] = useState<"save" | "token" | "test" | "wazzup" | "welcome" | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [newToken, setNewToken] = useState<string | null>(null);
  const { id, title, fields } = channel;
  const url = `/api/admin/${id}`;
  const dirty = fields.some(({ key }) => (draft[key] ?? "") !== (saved[key] ?? ""));

  async function run(kind: NonNullable<typeof busy>, action: () => Promise<Note>) {
    setBusy(kind);
    setNote(null);
    try {
      setNote(await action());
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  const save = () =>
    run("save", async () => {
      const data = await adminRequest<ChannelReply>(url, { method: "PUT", json: draft });
      onStatus(data[id] as ChannelStatus, data.values ?? {});
      return { tone: "ok", text: "Данные сохранены." };
    });

  const createToken = () =>
    run("token", async () => {
      const data = await adminRequest<ChannelReply>(url, {
        method: "POST",
        json: { action: "generate_verify_token" },
      });
      onStatus(data[id] as ChannelStatus, null);
      setNewToken(data.verifyToken ?? null);
      return { tone: "ok", text: "Verify Token создан и сохранён." };
    });

  const test = () =>
    run("test", async () => {
      const data = await adminRequest<{
        ok?: boolean;
        error?: string;
        verifiedName?: string;
        displayPhoneNumber?: string;
      }>(url, { method: "POST", json: { action: "test" } });
      if (!data.ok) return { tone: "error", text: data.error || "Подключение не работает." };
      const who = [data.verifiedName, data.displayPhoneNumber].filter(Boolean).join(", ");
      return { tone: "ok", text: `Подключение работает${who ? `: ${who}` : ""}.` };
    });

  const subscribe = () =>
    run("wazzup", async () => {
      const data = await adminRequest<ChannelReply>(url, { method: "POST" });
      onStatus(data[id] as ChannelStatus, null);
      return { tone: "ok", text: "Wazzup24 теперь шлёт сообщения сюда." };
    });

  if (guide && channel.guide) {
    return (
      <AgentDialog
        key="guide"
        title={`Как подключить ${title}`}
        onClose={onClose}
        foot={
          <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => setGuide(false)}>
            <ArrowLeft size={16} aria-hidden="true" /> К настройкам
          </button>
        }
      >
        <div className="magent-guide">
          <h3>Что нужно</h3>
          <ul>
            {channel.guide.need.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <h3>Шаги</h3>
          <ol>
            {channel.guide.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <p>{channel.guide.note}</p>
        </div>
      </AgentDialog>
    );
  }

  return (
    <AgentDialog
      key="form"
      title={title}
      sub={status.ready ? "Данные готовы" : "Нужно заполнить данные"}
      onClose={busy ? null : onClose}
      foot={
        channel.guide && (
          <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => setGuide(true)}>
            Как подключить
          </button>
        )
      }
    >
      {note && <AdsNote tone={note.tone}>{note.text}</AdsNote>}

      {status.webhookUrl && <CopyLine id={`${id}-webhook`} label="Адрес вебхука" value={status.webhookUrl} />}
      {newToken && (
        <CopyLine
          id={`${id}-token`}
          label="Новый Verify Token. Показывается один раз, вставьте его в Meta"
          value={newToken}
        />
      )}

      {instagram && (
        <div className="maudit-stack">
          {(
            [
              ["instagramDirectEnabled", "Личные сообщения", "Отвечать в Direct", instagram.direct],
              [
                "instagramCommentsEnabled",
                "Комментарии",
                "Публичный ответ под постом или Reels",
                instagram.comments,
              ],
            ] as const
          ).map(([key, name, hint, checked]) => (
            <div key={key} className="magent-toggle">
              <div>
                <strong>{name}</strong>
                <p className="maudit-hint">{hint}</p>
              </div>
              <Switch
                checked={checked}
                disabled={instagram.busy || !instagram.enabled}
                label={name}
                onChange={(next) => instagram.onChange({ [key]: next })}
              />
            </div>
          ))}
          {!instagram.enabled && <p className="maudit-hint">Сначала включите канал Instagram.</p>}
          {instagram.error && <AdsNote tone="error">{instagram.error}</AdsNote>}
        </div>
      )}

      {welcome && (
        <div className="maudit-stack">
          <div>
            <label className="mcat-label" htmlFor="tg-welcome">
              Приветствие на /start
            </label>
            <textarea
              id="tg-welcome"
              rows={5}
              maxLength={MAX_WELCOME_CHARS}
              value={welcome.value}
              onChange={(e) => welcome.onChange(e.target.value)}
              className="mcat-input"
            />
            <p className="magent-count">
              {welcome.value.length} из {MAX_WELCOME_CHARS}
            </p>
          </div>
          <SaveRow
            dirty={welcome.dirty}
            saving={busy === "welcome"}
            label="Сохранить приветствие"
            onCancel={welcome.onCancel}
            onSave={() =>
              void run("welcome", async () => {
                await welcome.onSave();
                return { tone: "ok", text: "Приветствие сохранено." };
              })
            }
          />
        </div>
      )}

      {fields.length > 0 && (
        <form
          className={welcome || instagram ? "maudit-block" : "maudit-stack"}
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty && !busy) void save();
          }}
        >
          {fields.map((field) => (
            <CredInput
              key={field.key}
              id={`${id}-${field.key}`}
              field={field}
              stored={status.fields.some((f) => f.key === field.env && f.configured)}
              value={draft[field.key] ?? ""}
              onChange={(value) => onDraft({ ...draft, [field.key]: value })}
            />
          ))}
          <p className="maudit-hint">Пустое поле ничего не стирает: останется сохранённое значение.</p>
          <div className="maudit-row magent-save">
            <button
              type="submit"
              disabled={!dirty || busy !== null}
              className={`mcat-btn ${dirty ? "mcat-btn--primary" : "mcat-btn--quiet"}`}
            >
              {busy === "save" ? "Сохраняем…" : "Сохранить данные"}
            </button>
            {id === "whatsapp" && (
              <>
                <button
                  type="button"
                  disabled={busy !== null}
                  className="mcat-btn mcat-btn--quiet"
                  onClick={() => void test()}
                >
                  {busy === "test" ? "Проверяем…" : "Проверить подключение"}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  className="mcat-btn mcat-btn--quiet"
                  onClick={() => void createToken()}
                >
                  {busy === "token" ? "Создаём…" : "Создать Verify Token"}
                </button>
              </>
            )}
          </div>
        </form>
      )}

      {id === "wazzup" && (
        <div className="maudit-stack">
          <p className="maudit-hint">
            Ключи задаются на сервере: <code>WAZZUP_API_KEY</code> и <code>WAZZUP_CHANNEL_ID</code>.
          </p>
          {status.missing.length > 0 && (
            <p className="maudit-hint is-warn">Не хватает: {status.missing.join(", ")}.</p>
          )}
          <div>
            <button
              type="button"
              disabled={busy !== null || !status.ready}
              className="mcat-btn mcat-btn--primary"
              onClick={() => void subscribe()}
            >
              {busy === "wazzup" && <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />}
              {busy === "wazzup" ? "Подключаем…" : "Получать сообщения из Wazzup"}
            </button>
          </div>
        </div>
      )}
    </AgentDialog>
  );
}

function CopyLine({ id, label, value }: { id: string; label: string; value: string }) {
  const { copied, failed, copy } = useCopy();
  return (
    <div>
      <label className="mcat-label" htmlFor={id}>
        {label}
      </label>
      <div className="maudit-line magent-line">
        <input
          id={id}
          readOnly
          value={value}
          className="mcat-input magent-mono"
          onFocus={(e) => e.target.select()}
        />
        <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => void copy(value)}>
          {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
          <span aria-live="polite">{copied ? "Скопировано" : "Копировать"}</span>
        </button>
      </div>
      {failed && (
        <p className="maudit-hint is-warn mt-2" role="alert">
          Браузер не дал скопировать. Нажмите на поле и скопируйте вручную.
        </p>
      )}
    </div>
  );
}

function CredInput({
  id,
  field,
  stored,
  value,
  onChange,
}: {
  id: string;
  field: ChannelField;
  stored: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div>
      <label className="mcat-label" htmlFor={id}>
        {field.label}
      </label>
      <div className="magent-cred">
        <input
          id={id}
          type={field.secret && !visible ? "password" : "text"}
          autoComplete={field.secret ? "new-password" : "off"}
          spellCheck={false}
          maxLength={2048}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={
            field.secret ? (stored ? "Сохранено. Вставьте новое, чтобы заменить" : "Не задано") : ""
          }
          className="mcat-input"
        />
        {field.secret && value && (
          <button
            type="button"
            className="magent-icon"
            aria-label={visible ? "Скрыть значение" : "Показать значение"}
            onClick={() => setVisible(!visible)}
          >
            {visible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
          </button>
        )}
      </div>
    </div>
  );
}
