"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import AdsNote from "@/components/ads/AdsNote";
import { LoadFailed, SaveRow } from "@/components/agent/AgentControls";
import { TextDialog } from "@/components/agent/AgentDialog";
import { useBrand } from "@/components/BrandProvider";
import StyledDropdown from "@/components/StyledDropdown";
import { adminRequest, errorText } from "@/lib/admin-request";
import {
  DEFAULT_INBOUND_IDLE_SEC,
  DEFAULT_INBOUND_MAX_WAIT_SEC,
  DEFAULT_MANAGER_NAME,
  DEFAULT_WELCOME_MESSAGE,
  INBOUND_IDLE_OPTIONS_SEC,
  MAX_INBOUND_MAX_WAIT_SEC,
  MAX_MANAGER_NAME_CHARS,
  MAX_PROMPT_BASE_CHARS,
  snapInboundIdleSec,
} from "@/lib/agent-settings-defaults";
import {
  buildSalesSystemPrompt,
  DEFAULT_PROMPT_BASE,
  MAYDI_WHATSAPP_PRESET,
  sanitizeManagerName,
  stripLegacyManagerIdentity,
} from "@/lib/sales-prompt";

type PromptForm = {
  managerName: string;
  promptBase: string;
  inboundIdleSec: number;
  inboundMaxWaitSec: number;
};
type StoredSettings = Partial<PromptForm> & { knowledgeBase?: string };
/** Шаблон меняет и то, чего нет в этой форме */
type TemplateExtra = { note: string; welcomeMessage: string; knowledgeBase?: string };

const maxWaitFor = (idle: number) =>
  Math.max(
    idle,
    Math.min(MAX_INBOUND_MAX_WAIT_SEC, Math.max(DEFAULT_INBOUND_MAX_WAIT_SEC, Math.round(idle * 2.5)))
  );

function formOf(s: StoredSettings = {}): PromptForm {
  const idle = snapInboundIdleSec(s.inboundIdleSec ?? DEFAULT_INBOUND_IDLE_SEC);
  const wait = Math.round(Number(s.inboundMaxWaitSec));
  return {
    managerName: s.managerName?.trim() || DEFAULT_MANAGER_NAME,
    promptBase: stripLegacyManagerIdentity(
      typeof s.promptBase === "string" ? s.promptBase : DEFAULT_PROMPT_BASE
    ),
    inboundIdleSec: idle,
    inboundMaxWaitSec: wait > 0 ? Math.min(MAX_INBOUND_MAX_WAIT_SEC, Math.max(idle, wait)) : maxWaitFor(idle),
  };
}

export default function AdminPromptSettings({
  knowledgeBase,
  onSaved,
}: {
  /** Текст «О компании» с этой страницы, вместе с несохранёнными правками */
  knowledgeBase: string;
  /** knowledgeBase передаётся, только если его поменял шаблон */
  onSaved: (knowledgeBase?: string) => void;
}) {
  const isClient = useBrand().key === "client";
  const [saved, setSaved] = useState<PromptForm | null>(null);
  const [form, setForm] = useState<PromptForm | null>(null);
  const [extra, setExtra] = useState<TemplateExtra | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await adminRequest<{ settings?: StoredSettings }>("/api/admin/agent-settings", {
        login: true,
      });
      const next = formOf(data.settings);
      setSaved(next);
      setForm(next);
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- загрузка при открытии
    void load();
  }, [load]);

  const fullPrompt = useMemo(
    () =>
      form && preview
        ? `${buildSalesSystemPrompt({
            promptBase: form.promptBase,
            knowledgeBase: extra?.knowledgeBase ?? knowledgeBase,
            managerName: form.managerName,
          })}\n\n—\nК ответу ещё добавляются подходящие фрагменты из загруженных файлов.`
        : "",
    [form, preview, extra, knowledgeBase]
  );

  if (!form || !saved) {
    return loadError ? (
      <section className="mteam-card">
        <LoadFailed
          what="Не удалось загрузить роль."
          error={loadError}
          onRetry={() => {
            setLoadError(null);
            void load();
          }}
        />
      </section>
    ) : (
      <div className="mads-skeleton" role="status" aria-label="Загружаем роль" />
    );
  }

  const dirty = extra !== null || JSON.stringify(form) !== JSON.stringify(saved);
  const patch = (next: Partial<PromptForm>) => {
    setNote(null);
    setForm({ ...form, ...next });
  };

  async function save() {
    if (!form) return;
    setSaving(true);
    setNote(null);
    try {
      const data = await adminRequest<{ settings?: StoredSettings }>("/api/admin/agent-settings", {
        method: "PUT",
        login: true,
        json: {
          ...form,
          managerName: sanitizeManagerName(form.managerName) || form.managerName.trim(),
          promptBase: stripLegacyManagerIdentity(form.promptBase),
          extraInstructions: "",
          ...(extra && { welcomeMessage: extra.welcomeMessage }),
          ...(extra?.knowledgeBase !== undefined && { knowledgeBase: extra.knowledgeBase }),
        },
      });
      const next = formOf(data.settings);
      setSaved(next);
      setForm(next);
      setExtra(null);
      setNote({ tone: "ok", text: "Роль сохранена." });
      onSaved(extra?.knowledgeBase === undefined ? undefined : data.settings?.knowledgeBase);
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mteam-card maudit-stack">
      <div className="mteam-head">
        <div>
          <h2>Роль и правила</h2>
          <p className="mteam-sub">Кто отвечает клиенту и как себя ведёт.</p>
        </div>
        <button
          type="button"
          className="mcat-btn mcat-btn--quiet mcat-btn--sm"
          onClick={() => setPreview(true)}
        >
          Итоговый промпт
        </button>
      </div>

      <fieldset disabled={saving} className="maudit-stack">
        <div className="maudit-fields maudit-fields--wide magent-top">
          <div>
            <label className="mcat-label" htmlFor="manager-name">
              Имя AI-менеджера
            </label>
            <input
              id="manager-name"
              value={form.managerName}
              maxLength={MAX_MANAGER_NAME_CHARS}
              placeholder={DEFAULT_MANAGER_NAME}
              onChange={(e) => patch({ managerName: e.target.value })}
              className="mcat-input"
            />
          </div>
          <div>
            <span className="mcat-label">Ждать, пока клиент допишет</span>
            <StyledDropdown
              className="mads-select"
              disabled={saving}
              value={String(form.inboundIdleSec)}
              options={INBOUND_IDLE_OPTIONS_SEC.map((sec) => ({
                value: String(sec),
                label: `${sec} секунд`,
              }))}
              onChange={(value) => {
                const idle = snapInboundIdleSec(Number(value));
                patch({ inboundIdleSec: idle, inboundMaxWaitSec: maxWaitFor(idle) });
              }}
            />
            <p className="maudit-hint mt-2">
              Несколько сообщений подряд получат один ответ. Дольше {form.inboundMaxWaitSec} секунд не ждёт.
            </p>
          </div>
        </div>
        <div>
          <label className="mcat-label" htmlFor="prompt-base">
            Роль, тон и правила
          </label>
          <textarea
            id="prompt-base"
            rows={12}
            maxLength={MAX_PROMPT_BASE_CHARS}
            value={form.promptBase}
            onChange={(e) => patch({ promptBase: e.target.value })}
            placeholder="Пусто: сработает стандартная роль консультанта"
            className="mcat-input"
          />
          <p className="magent-count">
            {form.promptBase.length.toLocaleString("ru-RU")} из{" "}
            {MAX_PROMPT_BASE_CHARS.toLocaleString("ru-RU")}
          </p>
        </div>
      </fieldset>

      <div className="maudit-row magent-templates">
        <span className="maudit-hint">Заполнить по шаблону:</span>
        <button
          type="button"
          disabled={saving}
          className="mcat-btn mcat-btn--quiet mcat-btn--sm"
          onClick={() => {
            patch({
              promptBase: DEFAULT_PROMPT_BASE,
              managerName: DEFAULT_MANAGER_NAME,
              inboundIdleSec: DEFAULT_INBOUND_IDLE_SEC,
              inboundMaxWaitSec: DEFAULT_INBOUND_MAX_WAIT_SEC,
            });
            setExtra({
              note: "При сохранении заменится и приветствие Telegram.",
              welcomeMessage: DEFAULT_WELCOME_MESSAGE,
            });
          }}
        >
          Стандартный
        </button>
        {!isClient && (
          <button
            type="button"
            disabled={saving}
            className="mcat-btn mcat-btn--quiet mcat-btn--sm"
            onClick={() => {
              patch({ promptBase: MAYDI_WHATSAPP_PRESET.promptBase });
              setExtra({
                note: "При сохранении заменятся и приветствие Telegram, и текст «О компании».",
                welcomeMessage: MAYDI_WHATSAPP_PRESET.welcomeMessage,
                knowledgeBase: MAYDI_WHATSAPP_PRESET.knowledgeBase,
              });
            }}
          >
            maydi для WhatsApp
          </button>
        )}
      </div>
      {extra && <p className="maudit-hint is-warn">{extra.note}</p>}

      {note && <AdsNote tone={note.tone}>{note.text}</AdsNote>}
      <SaveRow
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onCancel={() => {
          setForm(saved);
          setExtra(null);
          setNote(null);
        }}
      />

      {preview && (
        <TextDialog
          title="Итоговый промпт"
          sub={`${fullPrompt.length.toLocaleString("ru-RU")} символов: имя, роль и текст «О компании»`}
          text={fullPrompt}
          onClose={() => setPreview(false)}
        />
      )}
    </section>
  );
}
