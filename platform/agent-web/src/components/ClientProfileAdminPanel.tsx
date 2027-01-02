"use client";

import { Check, Copy, Download, ExternalLink, Link2, LoaderCircle, RefreshCw, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState, type FormEvent } from "react";
import AdsNote from "@/components/ads/AdsNote";
import { Switch } from "@/components/agent/AgentControls";
import IntegrationLogo from "@/components/catalog/IntegrationLogo";
import type {
  AdminClientProfileDTO,
  ClientCrmType,
  ClientCurrency,
  ClientIntegrationState,
  ClientIntegrationStatusItem,
  ClientProductKey,
  ClientProfileData,
  ClientProfileInviteSummary,
  ClientSecretsChecklist,
} from "@/lib/client-profile-schema";
import {
  CLIENT_CRM_TYPES,
  CLIENT_CURRENCIES,
  CLIENT_PRODUCT_CATALOG,
  computeManagedModuleDiff,
} from "@/lib/client-profile-schema";
import type { ClientProfileExports } from "@/lib/client-profile-export";
import type { KnownWorkspaceSummary } from "@/lib/workspace-modules";

const API = "/api/admin/client-profile";
const OFFLINE = "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";

const CRM_LABELS: Record<ClientCrmType, string> = {
  maydi: "Встроенная CRM maydi",
  amocrm: "amoCRM",
  bitrix24: "Битрикс24",
  none: "Без CRM",
};

const SECRET_ITEMS: ReadonlyArray<{
  key: keyof ClientSecretsChecklist;
  label: string;
}> = [
  { key: "metaAccessToken", label: "META_ACCESS_TOKEN (токен системного пользователя Meta)" },
  { key: "metaAppSecret", label: "META_APP_SECRET (секрет приложения для подписи вебхуков)" },
  { key: "telegramBotToken", label: "TELEGRAM_BOT_TOKEN (токен Telegram-бота)" },
  { key: "wazzupApiKey", label: "WAZZUP_API_KEY (ключ интеграции Wazzup)" },
  { key: "voiceSalesApiKey", label: "VOICE_SALES_API_KEY / WEBHOOK_SECRET (AI-обзвон)" },
];

type TabId = "profile" | "invite" | "export";
type ExportTabId = "projectsYaml" | "envTemplate" | "contractJson";
type IntegrationFilterId = "all" | "connected" | "disconnected";

const INTEGRATION_STATE_LABEL: Record<ClientIntegrationState, string> = {
  connected: "Подключена",
  partial: "В настройке",
  disconnected: "Не подключена",
};

const EXPORT_FILENAMES: Record<ExportTabId, string> = {
  projectsYaml: "projects.yaml",
  envTemplate: "client.env",
  contractJson: "client-profile.json",
};

function formatDateRu(iso: string | null): string {
  if (!iso) return "—";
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

async function callApi<T>(url: string, init?: RequestInit): Promise<
  { ok: true; data: T } | { ok: false; error: string }
> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const json = (await res.json().catch(() => null)) as
      | (T & { error?: string })
      | null;
    if (!res.ok || !json) {
      return {
        ok: false,
        error: json?.error || `Ошибка сервера (${res.status})`,
      };
    }
    return { ok: true, data: json };
  } catch {
    return { ok: false, error: OFFLINE };
  }
}

export default function ClientProfileAdminPanel({
  initialWorkspaces,
  initialDto,
  initialExports,
  initialIntegrations,
}: {
  initialWorkspaces: KnownWorkspaceSummary[];
  initialDto: AdminClientProfileDTO;
  initialExports: ClientProfileExports;
  initialIntegrations: ClientIntegrationStatusItem[];
}) {
  const [workspaces, setWorkspaces] = useState(initialWorkspaces);
  const [selectedId, setSelectedId] = useState(initialDto.workspaceId);
  const [profile, setProfile] = useState<ClientProfileData>(initialDto.profile);
  const [savedSnapshot, setSavedSnapshot] = useState(() =>
    JSON.stringify(initialDto.profile)
  );
  const [updatedAt, setUpdatedAt] = useState<string | null>(initialDto.updatedAt);
  const [inviteSummary, setInviteSummary] =
    useState<ClientProfileInviteSummary>(initialDto.inviteSummary);
  const [exportsData, setExportsData] =
    useState<ClientProfileExports>(initialExports);
  const [integrations, setIntegrations] =
    useState<ClientIntegrationStatusItem[]>(initialIntegrations);
  const [integrationFilter, setIntegrationFilter] =
    useState<IntegrationFilterId>("all");

  const [tab, setTab] = useState<TabId>("profile");
  const [exportTab, setExportTab] = useState<ExportTabId>("projectsYaml");
  const [search, setSearch] = useState("");
  const [newWorkspaceId, setNewWorkspaceId] = useState("");
  const [addError, setAddError] = useState("");

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<
    null | "save" | "apply" | "create_invite" | "revoke_invite"
  >(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [freshInviteUrl, setFreshInviteUrl] = useState("");
  const [confirmAction, setConfirmAction] = useState<null | "apply" | "revoke">(
    null
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const currentRef = useRef(initialDto.workspaceId);

  const dirty = useMemo(
    () => JSON.stringify(profile) !== savedSnapshot,
    [profile, savedSnapshot]
  );

  const moduleDiff = useMemo(
    () => computeManagedModuleDiff(profile.products),
    [profile.products]
  );

  const filteredWorkspaces = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workspaces.filter(
      (w) =>
        w.workspaceId.toLowerCase().includes(q) ||
        (w.brandName?.toLowerCase().includes(q) ?? false)
    );
  }, [workspaces, search]);

  const integrationCounts = useMemo(() => {
    let connected = 0;
    let partial = 0;
    let disconnected = 0;
    for (const item of integrations) {
      if (item.state === "connected") connected += 1;
      else if (item.state === "partial") partial += 1;
      else disconnected += 1;
    }
    return { connected, partial, disconnected };
  }, [integrations]);

  const visibleIntegrations = useMemo(() => {
    if (integrationFilter === "connected") {
      return integrations.filter((item) => item.state === "connected" || item.state === "partial");
    }
    if (integrationFilter === "disconnected") {
      return integrations.filter((item) => item.state === "disconnected");
    }
    return integrations;
  }, [integrations, integrationFilter]);

  function switchTab(next: TabId) {
    setTab(next);
    setError("");
    setNotice("");
    setConfirmAction(null);
  }

  async function loadWorkspace(workspaceId: string) {
    currentRef.current = workspaceId;
    setSelectedId(workspaceId);
    setLoading(true);
    setLoadError("");
    setError("");
    setNotice("");
    setFreshInviteUrl("");
    setConfirmAction(null);

    const res = await callApi<
      AdminClientProfileDTO & {
        exports: ClientProfileExports;
        integrations?: ClientIntegrationStatusItem[];
      }
    >(`${API}?workspaceId=${encodeURIComponent(workspaceId)}`);
    if (currentRef.current !== workspaceId) return;
    if (res.ok) {
      setProfile(res.data.profile);
      setSavedSnapshot(JSON.stringify(res.data.profile));
      setUpdatedAt(res.data.updatedAt);
      setInviteSummary(res.data.inviteSummary);
      setExportsData(res.data.exports);
      if (Array.isArray(res.data.integrations)) {
        setIntegrations(res.data.integrations);
      }
    } else {
      setLoadError(res.error);
    }
    setLoading(false);
  }

  function handleAddWorkspace(e: FormEvent) {
    e.preventDefault();
    const slug = newWorkspaceId.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{1,62}$/.test(slug)) {
      setAddError("Используйте латиницу в нижнем регистре, цифры, дефис или подчёркивание (2–63 симв.).");
      return;
    }
    setAddError("");
    if (!workspaces.some((w) => w.workspaceId === slug)) {
      setWorkspaces((prev) => [
        ...prev,
        { workspaceId: slug, overrideCount: 0, bridgeEnabled: false },
      ]);
    }
    setNewWorkspaceId("");
    void loadWorkspace(slug);
  }

  async function saveProfile() {
    setBusy("save");
    setError("");
    setNotice("");
    const res = await callApi<
      AdminClientProfileDTO & {
        exports: ClientProfileExports;
        integrations?: ClientIntegrationStatusItem[];
      }
    >(API, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: selectedId, profile }),
    });
    if (res.ok) {
      setProfile(res.data.profile);
      setSavedSnapshot(JSON.stringify(res.data.profile));
      setUpdatedAt(res.data.updatedAt);
      setInviteSummary(res.data.inviteSummary);
      setExportsData(res.data.exports);
      if (Array.isArray(res.data.integrations)) {
        setIntegrations(res.data.integrations);
      }
      const nextBrand = res.data.profile.company.brandName.trim() || undefined;
      setWorkspaces((prev) =>
        prev.map((w) =>
          w.workspaceId === selectedId ? { ...w, brandName: nextBrand } : w
        )
      );
      setNotice("Профиль клиента сохранён.");
    } else {
      setError(res.error);
    }
    setBusy(null);
  }

  async function runAction(
    action: "apply_modules" | "create_invite" | "revoke_invite"
  ) {
    setBusy(
      action === "apply_modules" ? "apply" : action
    );
    setError("");
    setNotice("");
    setConfirmAction(null);

    if (action === "create_invite") {
      const res = await callApi<{
        inviteUrl: string;
        expiresAt: string;
        inviteSummary: ClientProfileInviteSummary;
      }>(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: selectedId, action }),
      });
      if (res.ok) {
        setFreshInviteUrl(res.data.inviteUrl);
        setInviteSummary(res.data.inviteSummary);
        setNotice("Ссылка для клиента создана. Скопируйте её и отправьте бизнесу.");
      } else {
        setError(res.error);
      }
    } else if (action === "revoke_invite") {
      const res = await callApi<{ inviteSummary: ClientProfileInviteSummary }>(
        API,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId: selectedId, action }),
        }
      );
      if (res.ok) {
        setFreshInviteUrl("");
        setInviteSummary(res.data.inviteSummary);
        setNotice("Ссылка отозвана — клиент больше не сможет открыть анкету по ней.");
      } else {
        setError(res.error);
      }
    } else {
      const res = await callApi<{
        applied: Array<{ moduleKey: string; enabled: boolean }>;
        integrations?: ClientIntegrationStatusItem[];
      }>(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: selectedId, action }),
      });
      if (res.ok) {
        if (Array.isArray(res.data.integrations)) {
          setIntegrations(res.data.integrations);
        }
        const enabledCount = res.data.applied.filter((m) => m.enabled).length;
        setNotice(
          `Модули синхронизированы: включено ${enabledCount} из ${res.data.applied.length} управляемых модулей.`
        );
      } else {
        setError(res.error);
      }
    }
    setBusy(null);
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((now) => (now === key ? null : now)), 2000);
    } catch {
      setError("Не удалось скопировать автоматически. Выделите текст вручную.");
    }
  }

  function downloadText(key: ExportTabId, text: string) {
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = EXPORT_FILENAMES[key];
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function toggleProduct(productKey: ClientProductKey) {
    setProfile((prev) => {
      const exists = prev.products.includes(productKey);
      return {
        ...prev,
        products: exists
          ? prev.products.filter((k) => k !== productKey)
          : [...prev.products, productKey],
      };
    });
  }

  const updateCompany = <K extends keyof ClientProfileData["company"]>(
    key: K,
    value: ClientProfileData["company"][K]
  ) => setProfile((prev) => ({ ...prev, company: { ...prev.company, [key]: value } }));

  const updateDomains = <K extends keyof ClientProfileData["domains"]>(
    key: K,
    value: ClientProfileData["domains"][K]
  ) => setProfile((prev) => ({ ...prev, domains: { ...prev.domains, [key]: value } }));

  const updateMeta = <K extends keyof ClientProfileData["meta"]>(
    key: K,
    value: ClientProfileData["meta"][K]
  ) => setProfile((prev) => ({ ...prev, meta: { ...prev.meta, [key]: value } }));

  const updateChannels = <K extends keyof ClientProfileData["channels"]>(
    key: K,
    value: ClientProfileData["channels"][K]
  ) => setProfile((prev) => ({ ...prev, channels: { ...prev.channels, [key]: value } }));

  const updateSecretCheck = (
    key: keyof ClientSecretsChecklist,
    value: boolean
  ) =>
    setProfile((prev) => ({
      ...prev,
      secretsChecklist: { ...prev.secretsChecklist, [key]: value },
    }));

  return (
    <div className="mtool maudit mteam">
      <aside className="mtool-side" aria-label="Клиенты">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Найти клиента"
          aria-label="Найти клиента"
          autoComplete="off"
          className="mcat-input"
        />
        <div className="mquiz-list mws-list">
          {filteredWorkspaces.map((w) => (
            <button
              key={w.workspaceId}
              type="button"
              className="maudit-call"
              aria-pressed={w.workspaceId === selectedId}
              onClick={() => void loadWorkspace(w.workspaceId)}
            >
              <span className="maudit-call__top">
                <strong>{w.brandName || w.workspaceId}</strong>
              </span>
              <span className="maudit-call__meta">
                {w.brandName && w.brandName !== w.workspaceId ? `${w.workspaceId} · ` : ""}
                {w.overrideCount ? `Своих настроек: ${w.overrideCount}` : "Всё по умолчанию"}
                {w.bridgeEnabled && " · мост рекламы"}
              </span>
            </button>
          ))}
          {filteredWorkspaces.length === 0 && (
            <p className="maudit-hint">Клиенты не найдены</p>
          )}
        </div>

        <form className="mteam-card maudit-stack" onSubmit={handleAddWorkspace}>
          <div>
            <label className="mcat-label" htmlFor="mcp-ws-new">
              Новый клиент (код)
            </label>
            <div className="maudit-line">
              <input
                id="mcp-ws-new"
                value={newWorkspaceId}
                onChange={(e) => {
                  setNewWorkspaceId(e.target.value);
                  setAddError("");
                }}
                placeholder="cool_traffic"
                autoCapitalize="none"
                spellCheck={false}
                autoComplete="off"
                className="mcat-input"
              />
              <button
                type="submit"
                className="mcat-btn mcat-btn--quiet"
                disabled={!newWorkspaceId.trim()}
              >
                Открыть
              </button>
            </div>
          </div>
          {addError && <AdsNote tone="error">{addError}</AdsNote>}
        </form>
      </aside>

      <div className="mtool-main">
        <section className="mteam-card maudit-stack mcp-card" aria-busy={loading}>
          <div className="mcp-head">
            <div>
              <h2 className="break-words">{profile.company.brandName || selectedId}</h2>
              <p className="mteam-sub">
                Код пространства: <code className="mcp-inline-code">{selectedId}</code>
                {updatedAt ? ` · Обновлён ${formatDateRu(updatedAt)}` : " · Ещё не сохранялся"}
              </p>
            </div>
            <div className="mcat-tabs" role="group" aria-label="Разделы профиля клиента">
              {(
                [
                  ["profile", "Профиль"],
                  ["invite", "Ссылка для клиента"],
                  ["export", "Экспорт для деплоя"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className="mcat-tab"
                  aria-pressed={tab === id}
                  onClick={() => switchTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {loadError ? (
            <>
              <AdsNote tone="error">Профиль не загрузился. {loadError}</AdsNote>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet justify-self-start"
                onClick={() => void loadWorkspace(selectedId)}
              >
                Попробовать ещё раз
              </button>
            </>
          ) : (
            tab !== "profile" && (
              <>
                {error && <AdsNote tone="error">{error}</AdsNote>}
                {notice && <AdsNote tone="ok">{notice}</AdsNote>}
              </>
            )
          )}

          {loading && (
            <p className="maudit-hint" role="status">
              <LoaderCircle className="mads-spin inline" size={16} aria-hidden="true" /> Загружаем профиль…
            </p>
          )}

          {!loading && !loadError && tab === "profile" && (
            <div className="mcp-sections">
              <section className="mcp-section" aria-label="Интеграции клиента">
                <div className="mcp-int-head">
                  <div className="mcp-section-head">
                    <h3 className="mcp-section-title">Интеграции клиента</h3>
                    <p className="mcp-int-summary">
                      Подключено: <strong>{integrationCounts.connected}</strong>
                      {" · "}В настройке: <strong>{integrationCounts.partial}</strong>
                      {" · "}Не подключено: <strong>{integrationCounts.disconnected}</strong>
                    </p>
                  </div>
                  <div className="mcat-tabs" role="group" aria-label="Фильтр интеграций">
                    {(
                      [
                        ["all", "Все"],
                        ["connected", "Подключённые"],
                        ["disconnected", "Не подключённые"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className="mcat-tab"
                        aria-pressed={integrationFilter === id}
                        onClick={() => setIntegrationFilter(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {visibleIntegrations.length > 0 ? (
                  <div className="mcp-integrations">
                    {visibleIntegrations.map((item) => (
                      <div key={item.id} className="mcp-int-card" data-state={item.state}>
                        <div className="mcp-int-top">
                          <span className="mcp-int-name">
                            <IntegrationLogo id={item.id} size={20} />
                            <strong>{item.title}</strong>
                          </span>
                          <span className="mcp-int-badge" data-state={item.state}>
                            {INTEGRATION_STATE_LABEL[item.state]}
                          </span>
                        </div>
                        <p className="mcp-int-detail">{item.detail}</p>
                        {item.manageHref && (
                          item.external ? (
                            <a
                              href={item.manageHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mcp-int-link"
                            >
                              Открыть
                              <ExternalLink size={13} aria-hidden="true" />
                            </a>
                          ) : (
                            <Link href={item.manageHref} className="mcp-int-link">
                              Настроить →
                            </Link>
                          )
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="maudit-hint">В этом фильтре интеграций нет.</p>
                )}
              </section>

              <section className="mcp-section">
                <div className="mcp-section-head">
                  <h3 className="mcp-section-title">Компания и контакты</h3>
                </div>
                <div className="mcp-grid">
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-brand">Название бренда</label>
                    <input id="mcp-brand" className="mcat-input" value={profile.company.brandName} onChange={(e) => updateCompany("brandName", e.target.value)} maxLength={120} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-legal">Юридическое название</label>
                    <input id="mcp-legal" className="mcat-input" value={profile.company.legalName} onChange={(e) => updateCompany("legalName", e.target.value)} maxLength={160} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-niche">Ниша</label>
                    <input id="mcp-niche" className="mcat-input" value={profile.company.niche} onChange={(e) => updateCompany("niche", e.target.value)} maxLength={160} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-city">Город</label>
                    <input id="mcp-city" className="mcat-input" value={profile.company.city} onChange={(e) => updateCompany("city", e.target.value)} maxLength={100} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-site">Сайт компании</label>
                    <input id="mcp-site" className="mcat-input" value={profile.company.websiteUrl} onChange={(e) => updateCompany("websiteUrl", e.target.value)} placeholder="https://example.kz" maxLength={300} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-logo">Ссылка на логотип</label>
                    <input id="mcp-logo" className="mcat-input" value={profile.company.logoUrl} onChange={(e) => updateCompany("logoUrl", e.target.value)} placeholder="https://example.kz/logo.png" maxLength={300} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-tz">Часовой пояс</label>
                    <input id="mcp-tz" className="mcat-input" value={profile.company.timezone} onChange={(e) => updateCompany("timezone", e.target.value)} placeholder="Asia/Almaty" maxLength={64} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-cur">Валюта</label>
                    <select id="mcp-cur" className="mcat-input" value={profile.company.currency} onChange={(e) => updateCompany("currency", e.target.value as ClientCurrency)}>
                      {CLIENT_CURRENCIES.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-cname">Контактное лицо</label>
                    <input id="mcp-cname" className="mcat-input" value={profile.company.contactName} onChange={(e) => updateCompany("contactName", e.target.value)} maxLength={120} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-cphone">Телефон</label>
                    <input id="mcp-cphone" className="mcat-input" value={profile.company.contactPhone} onChange={(e) => updateCompany("contactPhone", e.target.value)} placeholder="+7 700 000 00 00" maxLength={40} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ctg">Telegram контакта</label>
                    <input id="mcp-ctg" className="mcat-input" value={profile.company.contactTelegram} onChange={(e) => updateCompany("contactTelegram", e.target.value)} placeholder="@username" maxLength={80} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-cemail">Email контакта</label>
                    <input id="mcp-cemail" className="mcat-input" type="email" value={profile.company.contactEmail} onChange={(e) => updateCompany("contactEmail", e.target.value)} maxLength={160} autoComplete="off" />
                  </div>
                </div>
              </section>

              <section className="mcp-section">
                <div className="mcp-section-head">
                  <h3 className="mcp-section-title">Подключаемые решения</h3>
                  <p className="maudit-hint">Отметьте купленные продукты — из них формируется команда запуска и список модулей.</p>
                </div>
                <div className="mcp-products">
                  {CLIENT_PRODUCT_CATALOG.map((item) => {
                    const checked = profile.products.includes(item.key);
                    return (
                      <label key={item.key} className="mcp-product" data-on={checked ? "true" : "false"}>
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

              <section className="mcp-section">
                <div className="mcp-section-head">
                  <h3 className="mcp-section-title">Домены сервисов</h3>
                </div>
                <div className="mcp-grid">
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-d-primary">Основной домен</label>
                    <input id="mcp-d-primary" className="mcat-input" value={profile.domains.primaryDomain} onChange={(e) => updateDomains("primaryDomain", e.target.value)} placeholder="maydi.net" maxLength={200} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-d-sales">Отдел продаж</label>
                    <input id="mcp-d-sales" className="mcat-input" value={profile.domains.salesDomain} onChange={(e) => updateDomains("salesDomain", e.target.value)} placeholder="sales.company.kz" maxLength={200} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-d-ads">Реклама и аналитика</label>
                    <input id="mcp-d-ads" className="mcat-input" value={profile.domains.adsDomain} onChange={(e) => updateDomains("adsDomain", e.target.value)} placeholder="target.company.kz" maxLength={200} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-d-rev">AI-репутация</label>
                    <input id="mcp-d-rev" className="mcat-input" value={profile.domains.reviewsDomain} onChange={(e) => updateDomains("reviewsDomain", e.target.value)} placeholder="reviews.company.kz" maxLength={200} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-d-post">Автопостинг</label>
                    <input id="mcp-d-post" className="mcat-input" value={profile.domains.autopostDomain} onChange={(e) => updateDomains("autopostDomain", e.target.value)} placeholder="post.company.kz" maxLength={200} autoComplete="off" />
                  </div>
                </div>
              </section>

              <section className="mcp-section">
                <div className="mcp-section-head">
                  <h3 className="mcp-section-title">Meta Ads и CAPI (только ID, без токенов)</h3>
                  <p className="maudit-hint">Для нового клиента используется его собственный бизнес-портфель и токен системного пользователя.</p>
                </div>
                <div className="mcp-grid">
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-biz">Business ID</label>
                    <input id="mcp-m-biz" className="mcat-input" value={profile.meta.businessId} onChange={(e) => updateMeta("businessId", e.target.value)} placeholder="291309207393384" maxLength={32} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-ad">Ad Account ID</label>
                    <input id="mcp-m-ad" className="mcat-input" value={profile.meta.adAccountId} onChange={(e) => updateMeta("adAccountId", e.target.value)} placeholder="3571933976357282 (можно с act_)" maxLength={40} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-ds">Dataset ID</label>
                    <input id="mcp-m-ds" className="mcat-input" value={profile.meta.datasetId} onChange={(e) => updateMeta("datasetId", e.target.value)} placeholder="1280093895958146" maxLength={32} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-px">Pixel ID</label>
                    <input id="mcp-m-px" className="mcat-input" value={profile.meta.pixelId} onChange={(e) => updateMeta("pixelId", e.target.value)} maxLength={32} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-waba">WhatsApp Business Account ID (WABA)</label>
                    <input id="mcp-m-waba" className="mcat-input" value={profile.meta.wabaId} onChange={(e) => updateMeta("wabaId", e.target.value)} maxLength={32} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-ig">Instagram Business Account ID</label>
                    <input id="mcp-m-ig" className="mcat-input" value={profile.meta.igAccountId} onChange={(e) => updateMeta("igAccountId", e.target.value)} maxLength={32} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-igds">Instagram Dataset ID (если отдельный)</label>
                    <input id="mcp-m-igds" className="mcat-input" value={profile.meta.igDatasetId} onChange={(e) => updateMeta("igDatasetId", e.target.value)} maxLength={32} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-m-fb">Страница Facebook (URL)</label>
                    <input id="mcp-m-fb" className="mcat-input" value={profile.meta.facebookPageUrl} onChange={(e) => updateMeta("facebookPageUrl", e.target.value)} placeholder="https://www.facebook.com/..." maxLength={300} autoComplete="off" />
                  </div>
                </div>
              </section>

              <section className="mcp-section">
                <div className="mcp-section-head">
                  <h3 className="mcp-section-title">Каналы и CRM</h3>
                </div>
                <div className="mcp-grid">
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ch-wa">Номер WhatsApp</label>
                    <input id="mcp-ch-wa" className="mcat-input" value={profile.channels.whatsappNumber} onChange={(e) => updateChannels("whatsappNumber", e.target.value)} placeholder="+7 702 000 00 00" maxLength={40} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ch-tg">Telegram-канал</label>
                    <input id="mcp-ch-tg" className="mcat-input" value={profile.channels.telegramChannel} onChange={(e) => updateChannels("telegramChannel", e.target.value)} placeholder="@channel или -100..." maxLength={120} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ch-alert">ID Telegram-чата для уведомлений</label>
                    <input id="mcp-ch-alert" className="mcat-input" value={profile.channels.telegramAlertChatId} onChange={(e) => updateChannels("telegramAlertChatId", e.target.value)} placeholder="-100..." maxLength={64} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ch-gcal">Google Calendar ID</label>
                    <input id="mcp-ch-gcal" className="mcat-input" value={profile.channels.googleCalendarId} onChange={(e) => updateChannels("googleCalendarId", e.target.value)} placeholder="owner@gmail.com" maxLength={200} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ch-crm">CRM-система</label>
                    <select id="mcp-ch-crm" className="mcat-input" value={profile.channels.crmType} onChange={(e) => updateChannels("crmType", e.target.value as ClientCrmType)}>
                      {CLIENT_CRM_TYPES.map((c) => (
                        <option key={c} value={c}>{CRM_LABELS[c]}</option>
                      ))}
                    </select>
                  </div>
                  <div className="mcp-field mcp-field--bottom">
                    <div className="mcp-switch-box">
                      <span>Используется Wazzup</span>
                      <Switch
                        checked={profile.channels.wazzupEnabled}
                        label="Используется Wazzup"
                        onChange={(next) => updateChannels("wazzupEnabled", next)}
                      />
                    </div>
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ch-amo">Домен amoCRM</label>
                    <input id="mcp-ch-amo" className="mcat-input" value={profile.channels.amocrmDomain} onChange={(e) => updateChannels("amocrmDomain", e.target.value)} placeholder="company.amocrm.ru" maxLength={200} autoComplete="off" />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-ch-b24">Портал Битрикс24 (URL)</label>
                    <input id="mcp-ch-b24" className="mcat-input" value={profile.channels.bitrixPortalUrl} onChange={(e) => updateChannels("bitrixPortalUrl", e.target.value)} placeholder="https://company.bitrix24.kz" maxLength={300} autoComplete="off" />
                  </div>
                </div>
              </section>

              <section className="mcp-section">
                <div className="mcp-section-head">
                  <h3 className="mcp-section-title">Чек-лист секретов на сервере клиента</h3>
                  <p className="maudit-hint">
                    Сами секреты здесь НЕ хранятся — отмечайте только то, что инженер уже прописал в{" "}
                    <code className="mcp-inline-code">.env</code>.
                  </p>
                </div>
                <div className="mcp-checklist">
                  {SECRET_ITEMS.map((item) => (
                    <div key={item.key} className="mcp-check">
                      <label>{item.label}</label>
                      <Switch
                        checked={profile.secretsChecklist[item.key]}
                        label={item.label}
                        onChange={(next) => updateSecretCheck(item.key, next)}
                      />
                    </div>
                  ))}
                </div>
              </section>

              <section className="mcp-section">
                <div className="mcp-section-head">
                  <h3 className="mcp-section-title">Заметки</h3>
                </div>
                <div className="mcp-grid">
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-notes-client">Комментарий клиента</label>
                    <textarea id="mcp-notes-client" className="mcat-input" rows={3} value={profile.notes.clientNotes} onChange={(e) => setProfile((prev) => ({ ...prev, notes: { ...prev.notes, clientNotes: e.target.value } }))} maxLength={2000} />
                  </div>
                  <div className="mcp-field">
                    <label className="mcat-label" htmlFor="mcp-notes-admin">Внутренние заметки команды (клиент не видит)</label>
                    <textarea id="mcp-notes-admin" className="mcat-input" rows={3} value={profile.notes.adminNotes} onChange={(e) => setProfile((prev) => ({ ...prev, notes: { ...prev.notes, adminNotes: e.target.value } }))} maxLength={2000} />
                  </div>
                </div>
              </section>

              {error && <AdsNote tone="error">{error}</AdsNote>}
              {notice && <AdsNote tone="ok">{notice}</AdsNote>}

              <div className="mcp-actions">
                <button
                  type="button"
                  className={`mcat-btn ${dirty ? "mcat-btn--primary" : "mcat-btn--quiet"}`}
                  disabled={busy !== null}
                  onClick={() => void saveProfile()}
                >
                  {busy === "save" && <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />}
                  {busy === "save" ? "Сохраняем…" : "Сохранить профиль"}
                </button>
                <button
                  type="button"
                  className="mcat-btn mcat-btn--quiet"
                  disabled={busy !== null || dirty || profile.products.length === 0}
                  title={
                    dirty
                      ? "Сначала сохраните профиль"
                      : profile.products.length === 0
                        ? "Сначала выберите хотя бы один продукт"
                        : undefined
                  }
                  onClick={() => setConfirmAction("apply")}
                >
                  <RefreshCw size={15} aria-hidden="true" />
                  Применить модули
                </button>
                {dirty && <span className="maudit-hint">Есть несохранённые изменения.</span>}
                {!dirty && profile.products.length === 0 && (
                  <span className="maudit-hint">Выберите хотя бы один продукт, чтобы применить модули.</span>
                )}
              </div>

              {confirmAction === "apply" && (
                <div className="mcp-confirm">
                  <span>
                    Обновить флаги управляемых модулей в <code className="mcp-inline-code">WorkspaceModule</code>?
                  </span>
                  <div className="maudit-hint">
                    <div>
                      <strong>Включатся ({moduleDiff.toEnable.length}):</strong>{" "}
                      {moduleDiff.toEnable.length ? moduleDiff.toEnable.join(", ") : "—"}
                    </div>
                    <div>
                      <strong>Отключатся ({moduleDiff.toDisable.length}):</strong>{" "}
                      {moduleDiff.toDisable.length ? moduleDiff.toDisable.join(", ") : "—"}
                    </div>
                  </div>
                  <div className="maudit-row">
                    <button
                      type="button"
                      className="mcat-btn mcat-btn--primary mcat-btn--sm"
                      disabled={busy !== null}
                      onClick={() => void runAction("apply_modules")}
                    >
                      Да, применить
                    </button>
                    <button
                      type="button"
                      className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                      onClick={() => setConfirmAction(null)}
                    >
                      Отмена
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!loading && !loadError && tab === "invite" && (
            <div className="mcp-section">
              <div className="mcp-callout">
                <ShieldCheck size={18} aria-hidden="true" />
                <p className="maudit-hint">
                  Секреты, пароли и API-токены в публичную анкету не попадают. По ссылке бизнес сможет
                  самостоятельно заполнить только данные компании, домены, контакты и публичные ID Meta/CRM.
                  Срок действия ссылки — 7 дней; при пересоздании прежняя ссылка перестаёт работать.
                </p>
              </div>

              <dl className="mteam-stats mcp-stats">
                <div>
                  <dt>Статус ссылки</dt>
                  <dd>{inviteSummary.active ? "Активна" : inviteSummary.revokedAt ? "Отозвана" : inviteSummary.expiresAt ? "Истекла" : "Ещё не создавалась"}</dd>
                </div>
                <div>
                  <dt>Действует до</dt>
                  <dd>{formatDateRu(inviteSummary.expiresAt)}</dd>
                </div>
                <div>
                  <dt>Последнее сохранение</dt>
                  <dd>{formatDateRu(inviteSummary.lastSubmittedAt)}</dd>
                </div>
                <div>
                  <dt>Отправок</dt>
                  <dd>{inviteSummary.submissionsCount}</dd>
                </div>
              </dl>

              {freshInviteUrl && (
                <div className="mcp-field">
                  <label className="mcat-label" htmlFor="mcp-invite-url">
                    Готовая ссылка (показывается один раз)
                  </label>
                  <div className="mcp-invite-url">
                    <input
                      id="mcp-invite-url"
                      className="mcat-input"
                      readOnly
                      value={freshInviteUrl}
                      autoComplete="off"
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <button
                      type="button"
                      className="mcat-btn mcat-btn--primary mcat-btn--sm"
                      onClick={() => void copyText("invite", freshInviteUrl)}
                    >
                      {copiedKey === "invite" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                      {copiedKey === "invite" ? "Скопировано" : "Скопировать"}
                    </button>
                  </div>
                </div>
              )}

              <div className="maudit-row">
                <button
                  type="button"
                  className="mcat-btn mcat-btn--primary"
                  disabled={busy !== null}
                  onClick={() => void runAction("create_invite")}
                >
                  {busy === "create_invite" ? (
                    <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />
                  ) : (
                    <Link2 size={16} aria-hidden="true" />
                  )}
                  {inviteSummary.active ? "Пересоздать ссылку" : "Создать ссылку для клиента"}
                </button>
                {inviteSummary.active && (
                  <button
                    type="button"
                    className="mcat-btn mcat-btn--quiet"
                    disabled={busy !== null}
                    onClick={() => setConfirmAction("revoke")}
                  >
                    Отозвать ссылку
                  </button>
                )}
              </div>

              {confirmAction === "revoke" && (
                <div className="mcp-confirm">
                  <span>Отозвать текущую ссылку для клиента? Старая ссылка перестанет открываться.</span>
                  <div className="maudit-row">
                    <button
                      type="button"
                      className="mcat-btn mcat-btn--primary mcat-btn--sm"
                      disabled={busy !== null}
                      onClick={() => void runAction("revoke_invite")}
                    >
                      Да, отозвать
                    </button>
                    <button
                      type="button"
                      className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                      onClick={() => setConfirmAction(null)}
                    >
                      Отмена
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!loading && !loadError && tab === "export" && (
            <div className="mcp-section">
              <p className="maudit-hint">
                Скачайте <code className="mcp-inline-code">client.env</code> (и{" "}
                <code className="mcp-inline-code">projects.yaml</code> для рекламы) в папку{" "}
                <code className="mcp-inline-code">deploy/client/</code> на сервере клиента и запустите{" "}
                <code className="mcp-inline-code">./install.sh</code>. Секреты в файл не подставляются:
                внутренние генерирует установщик, внешние вводятся на сервере. JSON-контракт также доступен
                через{" "}
                <code className="mcp-inline-code">GET /api/internal/client-profile?workspaceId={selectedId}</code>{" "}
                (заголовок <code className="mcp-inline-code">X-API-Key</code>).
              </p>
              <div className="mcp-export-bar">
                <div className="mcat-tabs" role="group" aria-label="Формат экспорта">
                  {(
                    [
                      ["projectsYaml", "projects.yaml"],
                      ["envTemplate", "client.env"],
                      ["contractJson", "client-profile.json"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className="mcat-tab"
                      aria-pressed={exportTab === id}
                      onClick={() => setExportTab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="maudit-row">
                  <button
                    type="button"
                    className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                    onClick={() => downloadText(exportTab, exportsData[exportTab])}
                  >
                    <Download size={16} aria-hidden="true" />
                    Скачать
                  </button>
                  <button
                    type="button"
                    className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                    onClick={() => void copyText(exportTab, exportsData[exportTab])}
                  >
                    {copiedKey === exportTab ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                    {copiedKey === exportTab ? "Скопировано" : "Скопировать"}
                  </button>
                </div>
              </div>
              <pre className="mcp-code">
                <code>{exportsData[exportTab]}</code>
              </pre>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
