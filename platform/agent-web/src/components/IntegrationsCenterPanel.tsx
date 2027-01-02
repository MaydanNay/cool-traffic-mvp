"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  LoaderCircle,
  Megaphone,
  RefreshCw,
  Send,
  TriangleAlert,
} from "lucide-react";
import AuditNotes from "@/components/AuditNotes";
import StyledDropdown from "@/components/StyledDropdown";
import AdsNote from "@/components/ads/AdsNote";
import IntegrationLogo from "@/components/catalog/IntegrationLogo";

type PreferredChannel = "auto" | "wazzup" | "whatsapp";

type IntegrationsOverview = {
  workspaceId: string;
  webLeadWebhook: {
    enabled: boolean;
    webhookUrl: string;
    hasSecret: boolean;
    secretEnvRef: string;
    autoGreetWhatsApp: boolean;
    greetingTemplate: string;
    preferredChannel: PreferredChannel;
    whatsappReady: boolean;
    wazzupReady: boolean;
  };
  googleCalendar: {
    enabled: boolean;
    calendarId: string;
    serviceAccountReady: boolean;
  };
  telegramTracker: {
    enabled: boolean;
    chatId: string | null;
    managerChatId: string | null;
    hasBotToken: boolean;
    hasWebhookSecret: boolean;
    webhookPath: string;
  };
  amocrm: {
    enabled: boolean;
  };
  bitrix24: {
    enabled: boolean;
    portalUrl: string | null;
    hasWebhookUrl: boolean;
    hasWebhookSecret: boolean;
    webhookPath: string;
  };
  adsBridge: {
    enabled: boolean;
  };
  outbox: {
    webhookConfigured: boolean;
    pendingCount: number;
    failedCount: number;
  };
};

type WebForm = {
  enabled: boolean;
  autoGreet: boolean;
  channel: PreferredChannel;
  greeting: string;
};
type CopyState = "idle" | "done" | "failed";
type CalendarForm = { enabled: boolean; calendarId: string };

type Busy = "web" | "test" | "calendar" | null;

const NO_CONNECTION = "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";

const webFormOf = ({ webLeadWebhook: web }: IntegrationsOverview): WebForm => ({
  enabled: web.enabled,
  autoGreet: web.autoGreetWhatsApp,
  channel: web.preferredChannel,
  greeting: web.greetingTemplate,
});
const calendarFormOf = ({ googleCalendar }: IntegrationsOverview): CalendarForm => ({
  enabled: googleCalendar.enabled,
  calendarId: googleCalendar.calendarId,
});
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

/** Запрос к API интеграций: ошибки всегда на русском. */
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", ...init });
  } catch {
    throw new Error(NO_CONNECTION);
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error || `Ошибка сервера (${res.status})`);
  return json;
}

export default function IntegrationsCenterPanel({ workspaceId }: { workspaceId: string }) {
  const [data, setData] = useState<IntegrationsOverview | null>(null);
  const [web, setWeb] = useState<WebForm | null>(null);
  const [calendar, setCalendar] = useState<CalendarForm | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [copy, setCopy] = useState<CopyState>("idle");
  const mainRef = useRef<HTMLElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  const fetchOverview = useCallback(
    () =>
      request<IntegrationsOverview>(`/api/crm/integrations?workspaceId=${encodeURIComponent(workspaceId)}`),
    [workspaceId]
  );

  const load = useCallback(async () => {
    try {
      const next = await fetchOverview();
      setData(next);
      setWeb(webFormOf(next));
      setCalendar(calendarFormOf(next));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [fetchOverview]);

  useEffect(() => {
    // Страница листается внутри: без фокуса PageDown и стрелки не работают
    mainRef.current?.focus({ preventScroll: true });
    void load();
  }, [load]);

  /** Действие, затем свежие данные. Форма, которую не сохраняли, остаётся как есть. */
  const run = async (
    kind: NonNullable<Busy>,
    init: { method: "PATCH" | "POST"; body: object },
    done: string,
    saved: (prev: IntegrationsOverview) => IntegrationsOverview = (prev) => prev
  ) => {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await request("/api/crm/integrations", {
        method: init.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, ...init.body }),
      });
      setNotice(done);
      // Уже выполнено: сбой обновления не должен выглядеть как ошибка действия
      const fresh = await fetchOverview().catch(() => null);
      setData((prev) => fresh ?? (prev && saved(prev)));
      // То, что успели изменить во время сохранения, не трогаем
      if (fresh && kind === "web")
        setWeb((now) =>
          now && same(now, { ...web!, greeting: web!.greeting.trim() }) ? webFormOf(fresh) : now
        );
      if (fresh && kind === "calendar") {
        setCalendar((now) =>
          now && same(now, { ...calendar!, calendarId: calendar!.calendarId.trim() })
            ? calendarFormOf(fresh)
            : now
        );
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopy("done");
      setTimeout(() => setCopy((now) => (now === "done" ? "idle" : now)), 2000);
    } catch {
      urlRef.current?.select();
      setCopy("failed");
    }
  };

  return (
    <main ref={mainRef} tabIndex={-1} className="mcat-wrap mint-main">
      <h1>Интеграции</h1>
      <p className="mhub-lead">Каждая подключается отдельно, к любому продукту.</p>
      <AuditNotes
        error={error}
        notice={notice}
        onClose={() => {
          setError(null);
          setNotice(null);
        }}
      />
      <div className="mint-body">
        {data && web && calendar ? (
          <>
            <WebLeadCard
              info={data.webLeadWebhook}
              form={web}
              dirty={!same(web, webFormOf(data))}
              busy={busy}
              copy={copy}
              urlRef={urlRef}
              onChange={(patch) => setWeb((now) => now && { ...now, ...patch })}
              onCopy={() => void copyUrl(data.webLeadWebhook.webhookUrl)}
              onSave={() => {
                const greeting = web.greeting.trim();
                setWeb({ ...web, greeting });
                void run(
                  "web",
                  {
                    method: "PATCH",
                    body: {
                      moduleKey: "web_lead_webhook",
                      enabled: web.enabled,
                      autoGreetWhatsApp: web.autoGreet,
                      preferredChannel: web.channel,
                      greetingTemplate: greeting,
                    },
                  },
                  "Настройки заявок с сайтов сохранены.",
                  (prev) => ({
                    ...prev,
                    webLeadWebhook: {
                      ...prev.webLeadWebhook,
                      enabled: web.enabled,
                      autoGreetWhatsApp: web.autoGreet,
                      preferredChannel: web.channel,
                      greetingTemplate: greeting,
                    },
                  })
                );
              }}
              onTest={() =>
                void run(
                  "test",
                  { method: "POST", body: { action: "test_web_lead" } },
                  "Тестовая заявка создана, она уже в CRM."
                )
              }
            />
            <CalendarCard
              ready={data.googleCalendar.serviceAccountReady}
              saved={calendarFormOf(data)}
              form={calendar}
              dirty={!same(calendar, calendarFormOf(data))}
              busy={busy}
              onChange={(patch) => setCalendar((now) => now && { ...now, ...patch })}
              onSave={() => {
                const next = { ...calendar, calendarId: calendar.calendarId.trim() };
                setCalendar(next);
                void run(
                  "calendar",
                  { method: "PATCH", body: { moduleKey: "google_calendar_sync", ...next } },
                  "Настройки Google Календаря сохранены.",
                  (prev) => ({ ...prev, googleCalendar: { ...prev.googleCalendar, ...next } })
                );
              }}
            />
            <div className="mint-grid">
              <SmallCard
                logo={<IntegrationLogo id="telegram" size={24} />}
                title="Telegram-трекер задач"
                on={data.telegramTracker.enabled}
                facts={[
                  ["Чат команды", data.telegramTracker.chatId || "не задан"],
                  ["Чат руководителя", data.telegramTracker.managerChatId || "не задан"],
                  ["Токен бота", data.telegramTracker.hasBotToken ? "есть" : "нет"],
                  ["Секрет вебхука", data.telegramTracker.hasWebhookSecret ? "есть" : "нет"],
                ]}
                href="/crm/digests"
                link="Управление командой"
              />
              <SmallCard
                logo={<IntegrationLogo id="bitrix24" size={24} />}
                title="Битрикс24"
                on={data.bitrix24.enabled}
                facts={[
                  ["Портал", data.bitrix24.portalUrl || "не задан"],
                  ["Входящий вебхук", data.bitrix24.hasWebhookUrl ? "есть" : "нет"],
                  ["Секрет исходящего", data.bitrix24.hasWebhookSecret ? "есть" : "нет"],
                ]}
                href="/sales?tab=settings"
                link="Статус и сверка"
              />
              <SmallCard
                logo={<IntegrationLogo id="amocrm" size={24} />}
                title="amoCRM"
                on={data.amocrm.enabled}
                facts={[["Что делает", "просмотр диалогов и сверка сделок"]]}
                href="/sales?tab=settings"
                link="Статус и сверка"
              />
              <SmallCard
                logo={<Megaphone size={21} aria-hidden="true" />}
                title="Реклама и внешний вебхук"
                on={data.adsBridge.enabled || data.outbox.webhookConfigured}
                facts={[
                  ["Связь с Meta Ads", data.adsBridge.enabled ? "включена" : "выключена"],
                  ["Внешний вебхук", data.outbox.webhookConfigured ? "есть" : "нет"],
                  ["Ждут отправки", String(data.outbox.pendingCount)],
                  [
                    "С ошибкой",
                    <span key="failed" className={data.outbox.failedCount ? "is-bad" : undefined}>
                      {data.outbox.failedCount}
                    </span>,
                  ],
                ]}
                href="/ads"
                link="Пульт рекламы"
              />
            </div>
          </>
        ) : loadError ? (
          <>
            <AdsNote tone="error">Не удалось загрузить интеграции. {loadError}</AdsNote>
            <div>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                onClick={() => {
                  setLoadError(null);
                  void load();
                }}
              >
                <RefreshCw size={16} aria-hidden="true" /> Повторить
              </button>
            </div>
          </>
        ) : (
          <div className="mint-skeleton" role="status" aria-label="Загружаем интеграции">
            <div className="mads-skeleton" />
            <div className="mads-skeleton" />
          </div>
        )}
      </div>
    </main>
  );
}

function Status({ on, ready = true }: { on: boolean; ready?: boolean }) {
  if (on && !ready) return <span className="mteam-tag mteam-tag--bad">Включено, но не готово</span>;
  return (
    <span className={`mteam-tag ${on ? "mteam-tag--accent" : ""}`}>{on ? "Включено" : "Выключено"}</span>
  );
}

function Ready({ on, label }: { on: boolean; label: string }) {
  const Icon = on ? Check : TriangleAlert;
  return (
    <span className="mteam-tag">
      <Icon size={14} className={on ? "is-mid" : undefined} aria-hidden="true" />
      {label}: {on ? "есть" : "нет"}
    </span>
  );
}

function SaveButton({
  busy,
  saving,
  dirty,
  onSave,
}: {
  busy: Busy;
  saving: boolean;
  dirty: boolean;
  onSave: () => void;
}) {
  return (
    <button
      type="button"
      disabled={busy !== null || !dirty}
      onClick={onSave}
      className={`mcat-btn ${dirty ? "mcat-btn--primary" : "mcat-btn--quiet"}`}
    >
      {saving && <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />}
      {saving ? "Сохраняем…" : "Сохранить"}
    </button>
  );
}

function WebLeadCard({
  info,
  form,
  dirty,
  busy,
  copy,
  urlRef,
  onChange,
  onCopy,
  onSave,
  onTest,
}: {
  info: IntegrationsOverview["webLeadWebhook"];
  form: WebForm;
  dirty: boolean;
  busy: Busy;
  copy: CopyState;
  urlRef: RefObject<HTMLInputElement | null>;
  onChange: (patch: Partial<WebForm>) => void;
  onCopy: () => void;
  onSave: () => void;
  onTest: () => void;
}) {
  const channelReady =
    form.channel === "wazzup"
      ? info.wazzupReady
      : form.channel === "whatsapp"
        ? info.whatsappReady
        : info.wazzupReady || info.whatsappReady;

  return (
    <section className="mteam-card mint-card">
      <div className="mint-top">
        <span className="mint-logo">
          <IntegrationLogo id="tilda" size={24} />
        </span>
        <div>
          <h2>Заявки с сайтов</h2>
          <p>Tilda, Taplink, Marquiz и любые формы. Заявка сразу попадает в CRM.</p>
        </div>
        <Status on={info.enabled} ready={info.hasSecret} />
      </div>

      <label className="mteam-check">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => onChange({ enabled: e.target.checked })}
        />
        Принимать заявки
      </label>

      <div>
        <label className="mcat-label" htmlFor="web-lead-url">
          Адрес для вставки на сайт
        </label>
        <div className="maudit-line mint-line">
          <input
            ref={urlRef}
            id="web-lead-url"
            readOnly
            value={info.webhookUrl}
            className="mcat-input mint-url"
            onFocus={(e) => e.target.select()}
          />
          <button type="button" className="mcat-btn mcat-btn--quiet" onClick={onCopy}>
            {copy === "done" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            <span aria-live="polite">{copy === "done" ? "Скопировано" : "Копировать"}</span>
          </button>
        </div>
        {copy === "failed" && (
          <p className="maudit-hint is-warn mt-2" role="alert">
            Браузер не дал скопировать. Адрес выделен, скопируйте его вручную.
          </p>
        )}
        <p className="maudit-hint mt-2">
          {info.hasSecret ? (
            <>
              Для Tilda добавьте в конец <code>?token=СЕКРЕТ</code>. Другие сервисы могут передать его в
              заголовке <code>X-Webhook-Secret</code>.
            </>
          ) : (
            <span className="is-bad">
              Заявки с сайта не принимаются: на сервере не задан секрет <code>{info.secretEnvRef}</code>.
            </span>
          )}
        </p>
      </div>

      <div className="maudit-block">
        <label className="mteam-check">
          <input
            type="checkbox"
            checked={form.autoGreet}
            onChange={(e) => onChange({ autoGreet: e.target.checked })}
          />
          Приветствие в WhatsApp на новую заявку
        </label>
        <div className="mint-channel">
          <span className="mcat-label">Через что отправлять</span>
          <StyledDropdown
            className="mads-select"
            value={form.channel}
            onChange={(v) => onChange({ channel: v as PreferredChannel })}
            options={[
              { value: "auto", label: "Авто: Wazzup, потом WhatsApp" },
              { value: "wazzup", label: "Только Wazzup" },
              { value: "whatsapp", label: "Только WhatsApp Cloud" },
            ]}
          />
        </div>
        <div className="mint-tags">
          <Ready on={info.wazzupReady} label="Ключ Wazzup" />
          <Ready on={info.whatsappReady} label="Ключ WhatsApp Cloud" />
        </div>
        {form.autoGreet && !channelReady && (
          <p className="maudit-hint is-warn">Приветствие не отправится: для этого канала нет ключа.</p>
        )}
        <div>
          <label className="mcat-label" htmlFor="web-lead-greeting">
            Текст приветствия
          </label>
          <textarea
            id="web-lead-greeting"
            rows={3}
            placeholder="Пусто: уйдёт стандартное приветствие"
            maxLength={1000}
            value={form.greeting}
            onChange={(e) => onChange({ greeting: e.target.value })}
            className="mcat-input"
          />
          <p className="maudit-hint mt-2">
            Подставятся сами: <code>{"{name}"}</code> имя, <code>{"{form}"}</code> форма,{" "}
            <code>{"{namePart}"}</code> имя с запятой, <code>{"{formPart}"}</code> форма в скобках.
          </p>
        </div>
      </div>

      <div className="maudit-row mint-actions">
        <SaveButton busy={busy} saving={busy === "web"} dirty={dirty} onSave={onSave} />
        <button type="button" disabled={busy !== null} onClick={onTest} className="mcat-btn mcat-btn--quiet">
          {busy === "test" ? (
            <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />
          ) : (
            <Send size={16} aria-hidden="true" />
          )}
          {busy === "test" ? "Отправляем…" : "Создать тестовую заявку"}
        </button>
        {dirty && <span className="mint-dirty">Есть несохранённые изменения</span>}
      </div>
    </section>
  );
}

function CalendarCard({
  ready,
  saved,
  form,
  dirty,
  busy,
  onChange,
  onSave,
}: {
  ready: boolean;
  saved: CalendarForm;
  form: CalendarForm;
  dirty: boolean;
  busy: Busy;
  onChange: (patch: Partial<CalendarForm>) => void;
  onSave: () => void;
}) {
  return (
    <section className="mteam-card mint-card">
      <div className="mint-top">
        <span className="mint-logo">
          <IntegrationLogo id="google-calendar" size={24} />
        </span>
        <div>
          <h2>Google Календарь</h2>
          <p>Задачи из CRM и Telegram-бота и планёрки сами появляются в календаре.</p>
        </div>
        <Status on={saved.enabled} ready={ready && Boolean(saved.calendarId)} />
      </div>
      <label className="mteam-check">
        <input
          type="checkbox"
          checked={form.enabled}
          onChange={(e) => onChange({ enabled: e.target.checked })}
        />
        Создавать события
      </label>
      {!ready && (
        <p className="maudit-hint is-bad">
          События не создаются: на сервере нет ключа Google <code>service_account.json</code>.
        </p>
      )}
      <div>
        <label className="mcat-label" htmlFor="calendar-id">
          Email рабочего календаря
        </label>
        <input
          id="calendar-id"
          inputMode="email"
          autoComplete="off"
          maxLength={200}
          value={form.calendarId}
          onChange={(e) => onChange({ calendarId: e.target.value })}
          placeholder="example@gmail.com"
          className="mcat-input"
        />
        {form.enabled && !form.calendarId.trim() && (
          <p className="maudit-hint is-warn mt-2">Укажите календарь, иначе события не создадутся.</p>
        )}
      </div>
      <div className="maudit-row mint-actions">
        <SaveButton busy={busy} saving={busy === "calendar"} dirty={dirty} onSave={onSave} />
        {dirty && <span className="mint-dirty">Есть несохранённые изменения</span>}
      </div>
    </section>
  );
}

function SmallCard({
  logo,
  title,
  on,
  facts,
  href,
  link,
}: {
  logo: ReactNode;
  title: string;
  on: boolean;
  facts: Array<[string, ReactNode]>;
  href: string;
  link: string;
}) {
  return (
    <section className="mteam-card mint-small">
      <div className="mint-top">
        <span className="mint-logo">{logo}</span>
        <div>
          <h2>{title}</h2>
        </div>
        <Status on={on} />
      </div>
      <dl className="mint-facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Link href={href} className="mcat-btn mcat-btn--quiet">
        {link} <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </section>
  );
}
