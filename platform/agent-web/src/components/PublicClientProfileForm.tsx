"use client";

import { Check, LoaderCircle, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import PublicShell from "@/components/public/PublicShell";
import {
  CLIENT_CRM_TYPES,
  CLIENT_CURRENCIES,
  CLIENT_PRODUCT_CATALOG,
  type ClientCrmType,
  type ClientCurrency,
  type ClientProductKey,
  type PublicClientProfileDTO,
  type PublicClientProfileData,
} from "@/lib/client-profile-schema";

const CRM_LABELS: Record<ClientCrmType, string> = {
  maydi: "Встроенная CRM maydi",
  amocrm: "amoCRM",
  bitrix24: "Битрикс24",
  none: "Пока без CRM",
};

function formatDateRu(iso: string | null): string {
  if (!iso) return "";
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

export default function PublicClientProfileForm({
  token,
  initial,
}: {
  token: string;
  initial: PublicClientProfileDTO;
}) {
  const [form, setForm] = useState<PublicClientProfileData>(initial.profile);
  const [brandTitle, setBrandTitle] = useState(initial.brandTitle);
  const [lastSubmittedAt, setLastSubmittedAt] = useState<string | null>(
    initial.lastSubmittedAt
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (error || savedNotice) {
      statusRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [error, savedNotice]);

  function toggleProduct(key: ClientProductKey) {
    setForm((prev) => ({
      ...prev,
      products: prev.products.includes(key)
        ? prev.products.filter((item) => item !== key)
        : [...prev.products, key],
    }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    setSavedNotice(false);
    try {
      const res = await fetch(
        `/api/public/client-profile/${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            company: form.company,
            domains: form.domains,
            products: form.products,
            meta: form.meta,
            channels: form.channels,
            clientNotes: form.clientNotes,
          }),
        }
      );
      const json = (await res.json().catch(() => null)) as
        | (PublicClientProfileDTO & { error?: string })
        | null;
      if (!res.ok || !json) {
        setError(json?.error || "Не удалось сохранить анкету. Проверьте поля и попробуйте ещё раз.");
      } else {
        setForm(json.profile);
        setBrandTitle(json.brandTitle);
        setLastSubmittedAt(json.lastSubmittedAt);
        setSavedNotice(true);
      }
    } catch {
      setError("Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <PublicShell wide foot={`Ссылка действует до ${formatDateRu(initial.expiresAt)}`}>
      <div className="mpub-text">
          <span className="mpub-badge">Анкета подключения</span>
          <h1>{brandTitle}</h1>
          <p>
            Заполните данные компании для настройки сервисов. Все поля можно заполнить
            не сразу — сохраните анкету и вернитесь позже по этой же ссылке.
          </p>
        </div>

        <div className="mpub-bonus">
          <ShieldCheck size={20} aria-hidden="true" />
          <span>
            Пароли, ключи и API-токены сюда вводить не нужно — инженер подключит их
            отдельно прямо на вашем сервере.
          </span>
        </div>

        <div ref={statusRef}>
          {savedNotice && (
            <div className="mpub-success" role="status">
              <strong>Данные сохранены.</strong> Команда внедрения уже видит обновления.
              Если нужно что-то дополнить, просто отредактируйте поля и нажмите «Сохранить» снова.
            </div>
          )}
          {!savedNotice && lastSubmittedAt && (
            <div className="mpub-info">
              Последнее сохранение: {formatDateRu(lastSubmittedAt)}
            </div>
          )}
          {error && (
            <div className="mpub-error" role="alert">
              {error}
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="mpub-body" style={{ padding: 0 }}>
          <section className="mpub-section">
            <h2>1. Компания и контакты</h2>
            <div className="mpub-form-grid">
              <div className="mpub-field">
                <label htmlFor="pub-brand">Название бренда</label>
                <input id="pub-brand" value={form.company.brandName} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, brandName: e.target.value } }))} maxLength={120} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-legal">Юридическое название</label>
                <input id="pub-legal" value={form.company.legalName} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, legalName: e.target.value } }))} maxLength={160} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-niche">Ниша / сфера бизнеса</label>
                <input id="pub-niche" value={form.company.niche} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, niche: e.target.value } }))} maxLength={160} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-city">Город</label>
                <input id="pub-city" value={form.company.city} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, city: e.target.value } }))} maxLength={100} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-site">Сайт компании</label>
                <input id="pub-site" value={form.company.websiteUrl} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, websiteUrl: e.target.value } }))} placeholder="https://company.kz" maxLength={300} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-cur">Основная валюта</label>
                <select id="pub-cur" value={form.company.currency} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, currency: e.target.value as ClientCurrency } }))}>
                  {CLIENT_CURRENCIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-cname">Контактное лицо</label>
                <input id="pub-cname" value={form.company.contactName} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, contactName: e.target.value } }))} maxLength={120} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-cphone">Телефон</label>
                <input id="pub-cphone" value={form.company.contactPhone} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, contactPhone: e.target.value } }))} placeholder="+7 700 000 00 00" maxLength={40} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-ctg">Telegram контакта</label>
                <input id="pub-ctg" value={form.company.contactTelegram} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, contactTelegram: e.target.value } }))} placeholder="@username" maxLength={80} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-cemail">Email контакта</label>
                <input id="pub-cemail" type="email" value={form.company.contactEmail} onChange={(e) => setForm((p) => ({ ...p, company: { ...p.company, contactEmail: e.target.value } }))} maxLength={160} autoComplete="off" />
              </div>
            </div>
          </section>

          <section className="mpub-section">
            <h2>2. Какие решения подключаем</h2>
            <div className="mpub-check-grid">
              {CLIENT_PRODUCT_CATALOG.map((item) => {
                const checked = form.products.includes(item.key);
                return (
                  <label key={item.key} className="mpub-check-card" data-on={checked ? "true" : "false"}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleProduct(item.key)}
                    />
                    <div>
                      <strong>{item.title}</strong>
                      <span>{item.description}</span>
                    </div>
                  </label>
                );
              })}
            </div>
          </section>

          <section className="mpub-section">
            <h2>3. Домены (если уже есть)</h2>
            <div className="mpub-form-grid">
              <div className="mpub-field">
                <label htmlFor="pub-d-primary">Основной домен</label>
                <input id="pub-d-primary" value={form.domains.primaryDomain} onChange={(e) => setForm((p) => ({ ...p, domains: { ...p.domains, primaryDomain: e.target.value } }))} placeholder="company.kz" maxLength={200} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-d-sales">Поддомен отдела продаж</label>
                <input id="pub-d-sales" value={form.domains.salesDomain} onChange={(e) => setForm((p) => ({ ...p, domains: { ...p.domains, salesDomain: e.target.value } }))} placeholder="sales.company.kz" maxLength={200} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-d-ads">Поддомен рекламы и аналитики</label>
                <input id="pub-d-ads" value={form.domains.adsDomain} onChange={(e) => setForm((p) => ({ ...p, domains: { ...p.domains, adsDomain: e.target.value } }))} placeholder="target.company.kz" maxLength={200} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-d-rev">Поддомен AI-репутации</label>
                <input id="pub-d-rev" value={form.domains.reviewsDomain} onChange={(e) => setForm((p) => ({ ...p, domains: { ...p.domains, reviewsDomain: e.target.value } }))} placeholder="reviews.company.kz" maxLength={200} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-d-post">Поддомен автопостинга</label>
                <input id="pub-d-post" value={form.domains.autopostDomain} onChange={(e) => setForm((p) => ({ ...p, domains: { ...p.domains, autopostDomain: e.target.value } }))} placeholder="post.company.kz" maxLength={200} autoComplete="off" />
              </div>
            </div>
          </section>

          <section className="mpub-section">
            <h2>4. Идентификаторы Meta (если подключаем рекламу / CAPI)</h2>
            <p className="mpub-hint">
              Все ID видны в Meta Business Settings и Events Manager. Токены сюда не вставляйте.
            </p>
            <div className="mpub-form-grid">
              <div className="mpub-field">
                <label htmlFor="pub-m-biz">Business ID</label>
                <input id="pub-m-biz" value={form.meta.businessId} onChange={(e) => setForm((p) => ({ ...p, meta: { ...p.meta, businessId: e.target.value } }))} placeholder="Только цифры" maxLength={32} autoComplete="off" />
                <span className="mpub-hint">Настройки компании → Информация о компании</span>
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-m-ad">Ad Account ID (рекламный кабинет)</label>
                <input id="pub-m-ad" value={form.meta.adAccountId} onChange={(e) => setForm((p) => ({ ...p, meta: { ...p.meta, adAccountId: e.target.value } }))} placeholder="Можно с префиксом act_" maxLength={40} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-m-ds">Dataset / Pixel ID</label>
                <input id="pub-m-ds" value={form.meta.datasetId} onChange={(e) => setForm((p) => ({ ...p, meta: { ...p.meta, datasetId: e.target.value } }))} maxLength={32} autoComplete="off" />
                <span className="mpub-hint">Events Manager → Наборы данных</span>
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-m-waba">WhatsApp Business Account ID (WABA)</label>
                <input id="pub-m-waba" value={form.meta.wabaId} onChange={(e) => setForm((p) => ({ ...p, meta: { ...p.meta, wabaId: e.target.value } }))} maxLength={32} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-m-ig">Instagram Business Account ID</label>
                <input id="pub-m-ig" value={form.meta.igAccountId} onChange={(e) => setForm((p) => ({ ...p, meta: { ...p.meta, igAccountId: e.target.value } }))} maxLength={32} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-m-fb">Ссылка на Страницу Facebook</label>
                <input id="pub-m-fb" value={form.meta.facebookPageUrl} onChange={(e) => setForm((p) => ({ ...p, meta: { ...p.meta, facebookPageUrl: e.target.value } }))} placeholder="https://www.facebook.com/..." maxLength={300} autoComplete="off" />
              </div>
            </div>
          </section>

          <section className="mpub-section">
            <h2>5. Каналы и CRM</h2>
            <div className="mpub-form-grid">
              <div className="mpub-field">
                <label htmlFor="pub-ch-wa">Номер WhatsApp для заявок</label>
                <input id="pub-ch-wa" value={form.channels.whatsappNumber} onChange={(e) => setForm((p) => ({ ...p, channels: { ...p.channels, whatsappNumber: e.target.value } }))} placeholder="+7 702 000 00 00" maxLength={40} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-ch-tg">Telegram-канал (для автопостинга)</label>
                <input id="pub-ch-tg" value={form.channels.telegramChannel} onChange={(e) => setForm((p) => ({ ...p, channels: { ...p.channels, telegramChannel: e.target.value } }))} placeholder="@channel или -100..." maxLength={120} autoComplete="off" />
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-ch-crm">Какую CRM используете</label>
                <select id="pub-ch-crm" value={form.channels.crmType} onChange={(e) => setForm((p) => ({ ...p, channels: { ...p.channels, crmType: e.target.value as ClientCrmType } }))}>
                  {CLIENT_CRM_TYPES.map((c) => (
                    <option key={c} value={c}>{CRM_LABELS[c]}</option>
                  ))}
                </select>
              </div>
              <div className="mpub-field">
                <label htmlFor="pub-ch-gcal">Google Calendar (email, если нужен)</label>
                <input id="pub-ch-gcal" value={form.channels.googleCalendarId} onChange={(e) => setForm((p) => ({ ...p, channels: { ...p.channels, googleCalendarId: e.target.value } }))} placeholder="owner@gmail.com" maxLength={200} autoComplete="off" />
              </div>
              {form.channels.crmType === "amocrm" && (
                <div className="mpub-field mpub-field--full">
                  <label htmlFor="pub-ch-amo">Домен amoCRM</label>
                  <input id="pub-ch-amo" value={form.channels.amocrmDomain} onChange={(e) => setForm((p) => ({ ...p, channels: { ...p.channels, amocrmDomain: e.target.value } }))} placeholder="company.amocrm.ru" maxLength={200} autoComplete="off" />
                </div>
              )}
              {form.channels.crmType === "bitrix24" && (
                <div className="mpub-field mpub-field--full">
                  <label htmlFor="pub-ch-b24">Портал Битрикс24</label>
                  <input id="pub-ch-b24" value={form.channels.bitrixPortalUrl} onChange={(e) => setForm((p) => ({ ...p, channels: { ...p.channels, bitrixPortalUrl: e.target.value } }))} placeholder="https://company.bitrix24.kz" maxLength={300} autoComplete="off" />
                </div>
              )}
              <div className="mpub-field mpub-field--full">
                <label htmlFor="pub-notes">Комментарий или особые пожелания</label>
                <textarea id="pub-notes" value={form.clientNotes} onChange={(e) => setForm((p) => ({ ...p, clientNotes: e.target.value }))} maxLength={2000} placeholder="Например, в какое время лучше проводить запуск или какие воронки важны." />
              </div>
            </div>
          </section>

          {error && (
            <div className="mpub-error" role="alert">
              {error}
            </div>
          )}
          {savedNotice && (
            <div className="mpub-success" role="status">
              Данные сохранены.
            </div>
          )}

          <button type="submit" className="mpub-btn" disabled={saving}>
            {saving ? (
              <LoaderCircle size={18} aria-hidden="true" />
            ) : savedNotice ? (
              <Check size={18} aria-hidden="true" />
            ) : null}
            {saving ? "Сохраняем…" : "Сохранить данные"}
          </button>
        </form>
    </PublicShell>
  );
}
