"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Bell,
  Check,
  Copy,
  Download,
  FileText,
  LibraryBig,
  LoaderCircle,
  RefreshCw,
  Send,
  Table2,
  X,
  type LucideIcon,
} from "lucide-react";
import AdsHeader from "@/components/ads/AdsHeader";
import AdsNote from "@/components/ads/AdsNote";
import AdsRunResult, { type ShownRun } from "@/components/ads/AdsRunResult";
import AdsSettings from "@/components/ads/AdsSettings";
import AdsStatus from "@/components/ads/AdsStatus";
import StyledDropdown from "@/components/StyledDropdown";
import {
  crmLabel,
  formatAmount,
  formatDuration,
  formatPercent,
  formatStamp,
  jobLabel,
  triggerLabel,
  yesterday,
} from "@/lib/ads-format";
import type { RunResult, RunRow } from "@/lib/ads-run";

type Role = "admin" | "manager" | "viewer";

type ProjectInfo = {
  project_id: string;
  name: string;
  enabled: boolean;
  currency: string;
  meta_ad_account_id?: string | null;
  meta_token_set?: boolean;
  crm_type?: string;
  features?: Record<string, boolean>;
  google_sheet_id?: string | null;
  sheet_tab_name?: string;
  telegram_chat_set?: boolean;
  alert_rules?: {
    max_cpl?: number | null;
    min_spend?: number | null;
    low_budget_amount?: number | null;
    min_balance_ratio?: number | null;
    no_leads_hours?: number | null;
  };
};

type PlaybookItem = {
  id: number;
  project_id: string;
  workspace_id?: string | null;
  niche?: string | null;
  ad_id: string;
  ad_name?: string | null;
  offer?: string | null;
  audience?: string | null;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  ctr?: number | null;
  cpl?: number | null;
  revenue: number;
  roas?: number | null;
  romi?: number | null;
  score: number;
  period_from: string;
  period_to: string;
};

type OutboxRow = {
  id: number;
  kind: string;
  project_id?: string | null;
  chat_id?: string | null;
  status: string;
  text: string;
  created_at: string;
};

type OnboardingRunRow = {
  id: number;
  brief_id: string;
  project_id: string;
  client_name: string;
  status: string;
  drive_folder_id?: string | null;
  sheet_id?: string | null;
  created_at: string;
};

type OnboardingResult = {
  status?: string;
  idempotent_replay?: boolean;
  project_id?: string;
  client_name?: string;
  drive_folder_id?: string | null;
  drive_folder_url?: string | null;
  sheet_id?: string | null;
  sheet_url?: string | null;
  tasks?: string[];
  yaml_snippet?: string;
};

const safeHttpsUrl = (value: string | null | undefined): string | null =>
  value && value.startsWith("https://") ? value : null;

type OverviewResponse = {
  reachable: boolean;
  serviceUrl: string;
  health: {
    status?: string;
    mock_mode?: boolean;
    dry_run?: boolean;
    timezone?: string;
    failing_jobs?: string[];
    scheduler?: { enabled: boolean; next_runs: Record<string, string | null> };
  } | null;
  healthError: string | null;
  apiError?: string | null;
  projects: ProjectInfo[];
  runs: RunRow[];
  playbooks: { count: number; items: PlaybookItem[] };
  outbox: OutboxRow[];
  onboardingRuns: OnboardingRunRow[];
};

type TabKey = "overview" | "playbooks" | "onboarding" | "outbox" | "settings";

const OUTBOX_LABELS: Record<string, string> = {
  alert: "Алерт",
  report: "Отчёт",
  lead: "Лид",
  onboarding: "Онбординг",
};
const OUTBOX_FILTERS = [
  { value: "", label: "Все сообщения" },
  { value: "alert", label: "Алерты" },
  { value: "report", label: "Отчёты" },
  { value: "lead", label: "Лиды" },
  { value: "onboarding", label: "Онбординг" },
];

/** Пороги алертов одной строкой на каждое правило. */
function alertRules(project: ProjectInfo): string[] {
  const rules = project.alert_rules;
  if (!rules || project.features?.alerts === false) return [];
  const money = (value: number) => formatAmount(value, project.currency);
  return [
    rules.max_cpl != null ? `Цена лида выше ${money(rules.max_cpl)}` : "",
    rules.no_leads_hours != null ? `Нет лидов ${rules.no_leads_hours} ч` : "",
    rules.low_budget_amount != null ? `Остаток бюджета ${money(rules.low_budget_amount)} и меньше` : "",
    rules.min_balance_ratio != null ? `Остаток меньше ${Math.round(rules.min_balance_ratio * 100)}% лимита` : "",
    rules.min_spend ? `Проверка от расхода ${money(rules.min_spend)}` : "",
  ].filter(Boolean);
}

const TASKS: Array<{ job: string; label: string; Icon: LucideIcon }> = [
  { job: "rnp", label: "Обновить РНП", Icon: Table2 },
  { job: "alerts", label: "Проверить алерты", Icon: Bell },
  { job: "report", label: "Недельный отчёт", Icon: FileText },
  { job: "capi-sync", label: "Передать в Meta CAPI", Icon: Send },
  { job: "playbooks", label: "Обновить базу связок", Icon: LibraryBig },
];

type JobRun = { run_id?: number; status?: string; result?: RunResult };

export default function AdsControlPanel({
  workspaceId,
  role,
  analyticsEnabled = true,
  canConfigure = false,
}: {
  workspaceId: string;
  role: Role;
  analyticsEnabled?: boolean;
  /** Расписание и чат общие на сервис: их меняет только администратор сервера */
  canConfigure?: boolean;
}) {
  const [tab, setTab] = useState<TabKey>("overview");
  const [selectedProject, setSelectedProject] = useState<string>("");
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningJob, setRunningJob] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [shownRun, setShownRun] = useState<ShownRun | null>(null);
  const [outboxKind, setOutboxKind] = useState("");
  const [dateJob, setDateJob] = useState("rnp");
  const [jobDate, setJobDate] = useState("");

  // Форма онбординга
  const [clientName, setClientName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [niche, setNiche] = useState("");
  const [metaAccountId, setMetaAccountId] = useState("");
  const [budgetMonthly, setBudgetMonthly] = useState("150000");
  const [targetCpl, setTargetCpl] = useState("900");
  const [crmType, setCrmType] = useState("altegio");
  const [contactEmail, setContactEmail] = useState("");
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingResult, setOnboardingResult] = useState<OnboardingResult | null>(null);
  const [copiedYaml, setCopiedYaml] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ workspaceId });
      if (selectedProject) params.set("project_id", selectedProject);
      const res = await fetch(`/api/ads/overview?${params.toString()}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as OverviewResponse & { error?: string };
      if (!res.ok) {
        setError(json.error || `Ошибка HTTP ${res.status}`);
        return;
      }
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка загрузки");
    } finally {
      setLoading(false);
    }
  }, [workspaceId, selectedProject]);

  useEffect(() => {
    void load();
  }, [load]);

  const triggerJob = async (job: string, extra?: Record<string, unknown>) => {
    if (role === "viewer") return;
    setRunningJob(job);
    setShownRun(null);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/ads/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          job,
          projectId: selectedProject || undefined,
          ...extra,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        details?: JobRun;
      } & JobRun;
      // Упавшую задачу сервис возвращает с ошибкой 500, но с подробностями
      const run = res.ok ? json : json.details;
      if (run?.result) {
        setShownRun({ job, id: run.run_id ?? null, status: run.status || "ok", result: run.result });
        await load();
      } else if (res.status === 409) {
        setError(`${jobLabel(job)}: задача уже выполняется, дождитесь окончания`);
      } else {
        setError(json.error || `Не удалось запустить: ${jobLabel(job)}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сети");
    } finally {
      setRunningJob(null);
    }
  };

  const submitOnboarding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientName.trim() || role === "viewer") return;
    setOnboardingBusy(true);
    setOnboardingResult(null);
    setCopiedYaml(false);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/ads/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          client_name: clientName.trim(),
          project_id: projectId.trim() || undefined,
          niche: niche.trim() || undefined,
          meta_ad_account_id: metaAccountId.trim() || undefined,
          budget_monthly: Number(budgetMonthly) || undefined,
          target_cpl: Number(targetCpl) || undefined,
          crm_type: crmType,
          contact_email: contactEmail.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as OnboardingResult & {
        error?: string;
      };
      if (!res.ok) {
        setError(json.error || "Не удалось добавить клиента");
      } else {
        setOnboardingResult(json);
        setNotice(
          json.status === "duplicate"
            ? `Клиент уже был создан${json.project_id ? `: ${json.project_id}` : ""}`
            : `Клиент добавлен${json.project_id ? `: ${json.project_id}` : ""}`
        );
        setClientName("");
        setProjectId("");
        setNiche("");
        setMetaAccountId("");
        setContactEmail("");
        await load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сети");
    } finally {
      setOnboardingBusy(false);
    }
  };

  const copyYamlSnippet = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedYaml(true);
    } catch {
      setCopiedYaml(false);
    }
  };

  const exportUrl = (format: "csv" | "json") => {
    const params = new URLSearchParams({ workspaceId, format });
    if (selectedProject) params.set("project_id", selectedProject);
    return `/api/ads/playbooks/export?${params.toString()}`;
  };

  const canEdit = role !== "viewer";
  const reachable = Boolean(data?.reachable);
  const projects = data?.projects ?? [];
  const runs = data?.runs ?? [];
  const playbooks = data?.playbooks?.items ?? [];
  const outbox = data?.outbox ?? [];
  const onboardingRuns = data?.onboardingRuns ?? [];
  const currencyOf = new Map(projects.map((p) => [p.project_id, p.currency]));
  const nameOf = (id: string) => projects.find((p) => p.project_id === id)?.name ?? id;
  const testMode = Boolean(data?.health?.mock_mode || data?.health?.dry_run);
  const failingJobs = data?.health?.failing_jobs ?? [];

  /** Пустой список бывает и потому, что сервис не ответил: это разные вещи. */
  const emptyText = (text: string, unknown = "Нет данных: сервис рекламы не ответил") =>
    reachable && !data?.apiError ? text : unknown;

  const tabs: Array<{ key: TabKey; label: string; count?: number }> = [
    { key: "overview", label: "Обзор" },
    { key: "playbooks", label: "База связок", count: data?.playbooks?.count },
    { key: "onboarding", label: "Новый клиент" },
    { key: "outbox", label: "Сообщения", count: data?.outbox?.length },
    ...(canConfigure ? [{ key: "settings" as const, label: "Настройки" }] : []),
  ];

  const timeZone = data?.health?.timezone;
  const stamp = (value: string | null | undefined) => formatStamp(value, timeZone);
  const scheduler = data?.health?.scheduler;
  const nextRun = (job: string) => scheduler?.next_runs?.[job.replace("-", "_")];
  const upcoming = Object.entries(scheduler?.next_runs ?? {})
    .filter((entry): entry is [string, string] => Boolean(entry[1]) && ["rnp", "alerts", "report"].includes(entry[0]))
    .sort((a, b) => Date.parse(a[1]) - Date.parse(b[1]))[0];
  const finished = runs.filter((run) => run.status !== "running");
  const okRuns = finished.filter((run) => run.status === "ok").length;
  const messages = outbox.filter((msg) => !outboxKind || msg.kind === outboxKind);
  const alertsCount = outbox.filter((msg) => msg.kind === "alert").length;
  const reportsCount = outbox.filter((msg) => msg.kind === "report").length;
  const leadsCount = outbox.filter((msg) => msg.kind === "lead").length;
  const onboardingCount = outbox.filter((msg) => msg.kind === "onboarding").length;
  const outboxBreakdown = outbox.length
    ? `Алерты ${alertsCount} · Отчёты ${reportsCount} · Лиды ${leadsCount}${
        onboardingCount > 0 ? ` · Онбординг ${onboardingCount}` : ""
      }`
    : "Сообщений пока нет";
  const activeProjects = projects.filter((p) => p.enabled).length;

  // В журнале нет проекта, поэтому при выбранном проекте время запуска было бы чужим
  const lastRun = (job: string) =>
    selectedProject ? undefined : runs.find((run) => run.job.replace("_", "-") === job);

  return (
    <>
      <AdsHeader active="/ads" canEdit={canEdit} analyticsEnabled={analyticsEnabled} />

      <main className="mcat-wrap mads-main">
        <div className="mads-title">
          <div>
            <h1>Пульт рекламы</h1>
            <p>{testMode ? "Тестовый режим: данные и отправки не настоящие" : "Проекты, запуски и лучшие объявления Meta Ads"}</p>
          </div>
          <div className="mads-title__side">
            <StyledDropdown
              value={selectedProject}
              onChange={setSelectedProject}
              className="mads-select"
              options={[
                { value: "", label: "Все проекты" },
                ...projects.map((p) => ({ value: p.project_id, label: p.name })),
              ]}
            />
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="mcat-btn mcat-btn--quiet"
            >
              <RefreshCw size={15} aria-hidden="true" className={loading ? "mads-spin" : undefined} />
              {loading ? "Обновляю" : "Обновить"}
            </button>
          </div>
        </div>

        <nav className="mcat-tabs" aria-label="Разделы пульта">
          {tabs.map(({ key, label, count }) => (
            <button
              key={key}
              type="button"
              className="mcat-tab"
              aria-pressed={tab === key}
              onClick={(event) => {
                setTab(key);
                // На телефоне вкладки листаются вбок: выбранная не должна прятаться за краем
                event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
              }}
            >
              {label}
              {count ? <span>{count}</span> : null}
            </button>
          ))}
        </nav>

        <div className="mads-notes">
          {data && !data.reachable && data.healthError && (
            <AdsNote tone="error">
              <strong>Сервис рекламы не отвечает.</strong> {data.healthError}. Проверьте{" "}
              <code>COOL_TRAFFIC_URL</code> ({data.serviceUrl}).
            </AdsNote>
          )}
          {data?.apiError && (
            <AdsNote tone="error">
              <strong>Сервис рекламы не принял запрос.</strong> {data.apiError}. Проверьте{" "}
              <code>COOL_TRAFFIC_API_KEY</code>.
            </AdsNote>
          )}
          {failingJobs.length > 0 && (
            <AdsNote tone="error">Задачи с ошибками: {failingJobs.map(jobLabel).join(", ")}</AdsNote>
          )}
          {error && <AdsNote tone="error">{error}</AdsNote>}
          {notice && <AdsNote tone="ok">{notice}</AdsNote>}
        </div>

        {!data && loading ? (
          <div className="mads-body" role="status" aria-label="Загружаю данные">
            <div className="mads-skeleton" />
            <div className="mads-skeleton" />
          </div>
        ) : null}

        {data && tab === "overview" && (
          <div className="mads-body">
            {reachable && !data.apiError && (
              <dl className="mads-stats">
                <div>
                  <dt>Активные проекты</dt>
                  <dd>{activeProjects}</dd>
                </div>
                <div>
                  <dt>Запуски без ошибок</dt>
                  <dd>
                    {finished.length ? `${okRuns} из ${finished.length}` : "—"}
                  </dd>
                </div>
                <div>
                  <dt>{upcoming ? `Следующий запуск, ${jobLabel(upcoming[0])}` : "Следующий запуск"}</dt>
                  <dd>{upcoming ? stamp(upcoming[1]) : scheduler?.enabled === false ? "Расписание выключено" : "—"}</dd>
                </div>
                <div>
                  <dt>Сообщения в Telegram</dt>
                  <dd>{outbox.length}</dd>
                  <small>{outboxBreakdown}</small>
                </div>
              </dl>
            )}
            {canEdit && (
              <section>
                <h2 className="mads-h">
                  Запустить {selectedProject ? `для «${nameOf(selectedProject)}»` : "для всех проектов"}
                </h2>
                <div className="mads-tasks">
                  {TASKS.map(({ job, label, Icon }) => {
                    const busy = runningJob === job;
                    const last = lastRun(job);
                    return (
                      <button
                        key={job}
                        type="button"
                        className="mads-task"
                        aria-busy={busy}
                        disabled={runningJob !== null || !reachable}
                        onClick={() => void triggerJob(job)}
                      >
                        {busy ? (
                          <LoaderCircle size={20} aria-hidden="true" className="mads-spin" />
                        ) : (
                          <Icon size={20} strokeWidth={1.7} aria-hidden="true" />
                        )}
                        <strong>{label}</strong>
                        {busy ? (
                          <span>Выполняется</span>
                        ) : last?.status === "error" ? (
                          <span className="mads-danger">Ошибка, {stamp(last.started_at)}</span>
                        ) : (
                          <span>
                            {last
                              ? `Запускали ${stamp(last.started_at)}`
                              : selectedProject
                                ? "Только этот проект"
                                : emptyText("Недавно не запускали", "Нет данных")}
                          </span>
                        )}
                        {!busy && nextRun(job) ? <span>Следующий {stamp(nextRun(job))}</span> : null}
                      </button>
                    );
                  })}
                </div>
                <form
                  className="mads-date"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (jobDate) void triggerJob(dateJob, dateJob === "rnp" ? { date: jobDate } : { endDate: jobDate });
                  }}
                >
                  <span>За другую дату:</span>
                  <StyledDropdown
                    value={dateJob}
                    onChange={setDateJob}
                    className="mads-select"
                    options={[
                      { value: "rnp", label: "РНП за день" },
                      { value: "report", label: "Отчёт за неделю до" },
                    ]}
                  />
                  <input
                    type="date"
                    required
                    max={yesterday(timeZone)}
                    value={jobDate}
                    onChange={(event) => setJobDate(event.target.value)}
                    aria-label={dateJob === "rnp" ? "Дата РНП" : "Последний день недели"}
                    className="mcat-input"
                  />
                  <button
                    type="submit"
                    className="mcat-btn mcat-btn--quiet"
                    disabled={!jobDate || runningJob !== null || !reachable}
                  >
                    Запустить
                  </button>
                </form>
              </section>
            )}

            {shownRun && <AdsRunResult run={shownRun} nameOf={nameOf} onClose={() => setShownRun(null)} />}

            <section>
              <h2 className="mads-h">Проекты</h2>
              {projects.length > 0 ? (
                <div className="mads-projects">
                  {projects.map((p) => (
                    <article key={p.project_id} className="mads-card">
                      <div className="mads-card__top">
                        <h3>{p.name}</h3>
                        <AdsStatus status={p.enabled ? "enabled" : "disabled"} />
                      </div>
                      <dl>
                        <div>
                          <dt>ID</dt>
                          <dd>{p.project_id}</dd>
                        </div>
                        <div>
                          <dt>Кабинет Meta</dt>
                          <dd>
                            {p.meta_ad_account_id
                              ? p.meta_ad_account_id.startsWith("act_")
                                ? p.meta_ad_account_id
                                : `act_${p.meta_ad_account_id}`
                              : "Не указан"}
                          </dd>
                        </div>
                        <div>
                          <dt>Токен Meta</dt>
                          <dd className={p.meta_token_set ? undefined : "mads-danger"}>
                            {p.meta_token_set ? "Задан" : "Не задан"}
                          </dd>
                        </div>
                        <div>
                          <dt>CRM и валюта</dt>
                          <dd>
                            {crmLabel(p.crm_type)}, {p.currency}
                          </dd>
                        </div>
                        <div>
                          <dt>Таблица РНП</dt>
                          <dd className={p.google_sheet_id ? undefined : "mads-danger"}>
                            {p.google_sheet_id ? (
                              <a
                                href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(p.google_sheet_id)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                {p.sheet_tab_name ? `Лист «${p.sheet_tab_name}»` : "Открыть"}
                              </a>
                            ) : (
                              "Не указана"
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Чат Telegram</dt>
                          <dd className={p.telegram_chat_set ? undefined : "mads-danger"}>
                            {p.telegram_chat_set ? "Задан" : "Не задан"}
                          </dd>
                        </div>
                      </dl>
                      {p.features && Object.keys(p.features).length > 0 && (
                        <ul className="mads-features" aria-label="Функции">
                          {Object.entries(p.features).map(([key, on]) => (
                            <li key={key} className={on ? undefined : "is-off"}>
                              {jobLabel(key)}
                              {on ? null : <span className="sr-only"> (выключено)</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                      {alertRules(p).length > 0 && (
                        <details className="mads-rules">
                          <summary>Когда присылать алерт</summary>
                          <ul>
                            {alertRules(p).map((rule) => (
                              <li key={rule}>{rule}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <div className="mads-card mads-empty">
                  <p>{emptyText("Проектов пока нет")}</p>
                  {canEdit && reachable && !data.apiError && (
                    <button
                      type="button"
                      className="mcat-btn mcat-btn--primary"
                      onClick={() => setTab("onboarding")}
                    >
                      Добавить клиента
                    </button>
                  )}
                </div>
              )}
            </section>

            <section>
              <h2 className="mads-h">Последние запуски</h2>
              {runs.length > 0 ? (
                <div className="mads-table mads-runs">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Задача</th>
                        <th scope="col">Запуск</th>
                        <th scope="col">Статус</th>
                        <th scope="col">Начало</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.map((run) => (
                        <tr key={run.id}>
                          <td>
                            <button
                              type="button"
                              title="Показать результат"
                              onClick={() =>
                                setShownRun({
                                  job: run.job,
                                  id: run.id,
                                  status: run.status,
                                  result: run.summary ?? {},
                                })
                              }
                            >
                              <strong>{jobLabel(run.job)}</strong>
                            </button>
                          </td>
                          <td>
                            {triggerLabel(run.trigger)}, #{run.id}
                          </td>
                          <td>
                            <AdsStatus status={run.status} />
                          </td>
                          <td>
                            {stamp(run.started_at)}
                            {formatDuration(run.started_at, run.finished_at)
                              ? `, ${formatDuration(run.started_at, run.finished_at)}`
                              : ""}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="mads-card mads-empty">{emptyText("Запусков пока нет")}</div>
              )}
            </section>
          </div>
        )}

        {data && tab === "playbooks" && (
          <section className="mads-body">
            {shownRun?.job === "playbooks" && (
              <AdsRunResult run={shownRun} nameOf={nameOf} onClose={() => setShownRun(null)} />
            )}
            <div>
              <div className="mads-row">
                <h2 className="mads-h">Лучшие объявления по неделям</h2>
                <div className="mads-row__actions">
                  <a href={exportUrl("csv")} className="mcat-btn mcat-btn--quiet">
                    <Download size={15} aria-hidden="true" /> CSV
                  </a>
                  <a href={exportUrl("json")} className="mcat-btn mcat-btn--quiet">
                    <Download size={15} aria-hidden="true" /> JSON
                  </a>
                  {canEdit && (
                    <button
                      type="button"
                      disabled={runningJob !== null || !reachable}
                      onClick={() => void triggerJob("playbooks", { topN: 10 })}
                      className="mcat-btn mcat-btn--primary"
                    >
                      {runningJob === "playbooks" ? "Выгружаю" : "Выгрузить за неделю"}
                    </button>
                  )}
                </div>
              </div>

              {playbooks.length > 0 ? (
                <div className="mads-table mads-table--wide" tabIndex={0} role="region" aria-label="База связок">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Объявление</th>
                        <th scope="col">Проект</th>
                        <th scope="col">Аудитория</th>
                        <th scope="col" className="is-num">Расход</th>
                        <th scope="col" className="is-num">Лиды</th>
                        <th scope="col" className="is-num">CPL</th>
                        <th scope="col" className="is-num">CTR</th>
                        <th scope="col" className="is-num">ROMI</th>
                        <th scope="col" className="is-num">Период</th>
                      </tr>
                    </thead>
                    <tbody>
                      {playbooks.map((item) => {
                        const currency = currencyOf.get(item.project_id);
                        const romi = item.romi ?? null;
                        return (
                          <tr key={`${item.project_id}-${item.ad_id}-${item.period_to}`}>
                            <td className="mads-clip">
                              <strong>{item.ad_name || item.ad_id}</strong>
                              {item.offer ? <small>{item.offer}</small> : null}
                            </td>
                            <td>
                              {nameOf(item.project_id)}
                              {item.niche ? <small>{item.niche}</small> : null}
                            </td>
                            <td className="mads-clip">{item.audience || "—"}</td>
                            <td className="is-num">{formatAmount(item.spend, currency)}</td>
                            <td className="is-num">
                              <strong>{formatAmount(item.leads)}</strong>
                            </td>
                            <td className="is-num">{formatAmount(item.cpl, currency)}</td>
                            <td className="is-num">{formatPercent(item.ctr)}</td>
                            <td
                              className={`is-num ${romi === null ? "" : romi < 0 ? "mads-danger" : "is-good"}`}
                            >
                              {formatPercent(romi)}
                            </td>
                            <td className="is-num">
                              {formatStamp(item.period_from)} – {formatStamp(item.period_to)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="mads-card mads-empty">
                  {emptyText(canEdit ? "Записей пока нет. Нажмите «Выгрузить за неделю»" : "Записей пока нет")}
                </div>
              )}
            </div>
          </section>
        )}

        {data && tab === "onboarding" && (
          <div className="mads-body">
            <div className="mads-split">
              {canEdit && (
                <form onSubmit={(e) => void submitOnboarding(e)} className="mcat-form">
                  <h2 className="mads-h">Новый клиент</h2>
                  <div className="mcat-form__grid">
                    <label className="is-full">
                      <span className="mcat-label">Название *</span>
                      <input
                        required
                        value={clientName}
                        onChange={(e) => setClientName(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <label>
                      <span className="mcat-label">Ниша</span>
                      <input
                        placeholder="Стоматология"
                        value={niche}
                        onChange={(e) => setNiche(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <label>
                      <span className="mcat-label">ID проекта (авто, если пусто)</span>
                      <input
                        placeholder="stomatologiya-ulybka"
                        value={projectId}
                        onChange={(e) => setProjectId(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <div>
                      <span className="mcat-label">CRM</span>
                      <StyledDropdown
                        value={crmType}
                        onChange={setCrmType}
                        className="mads-select mads-form-select"
                        options={[
                          { value: "altegio", label: "Altegio" },
                          { value: "amocrm", label: "amoCRM" },
                          { value: "none", label: "Без CRM" },
                        ]}
                      />
                    </div>
                    <label>
                      <span className="mcat-label">Бюджет в месяц</span>
                      <input
                        type="number"
                        value={budgetMonthly}
                        onChange={(e) => setBudgetMonthly(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <label>
                      <span className="mcat-label">Целевой CPL</span>
                      <input
                        type="number"
                        value={targetCpl}
                        onChange={(e) => setTargetCpl(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <label>
                      <span className="mcat-label">ID кабинета Meta</span>
                      <input
                        placeholder="act_..."
                        value={metaAccountId}
                        onChange={(e) => setMetaAccountId(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                    <label>
                      <span className="mcat-label">Email для доступа к таблице</span>
                      <input
                        type="email"
                        value={contactEmail}
                        onChange={(e) => setContactEmail(e.target.value)}
                        className="mcat-input"
                      />
                    </label>
                  </div>
                  <div className="mcat-form__foot">
                    <span />
                    <button
                      type="submit"
                      disabled={onboardingBusy || !reachable}
                      className="mcat-btn mcat-btn--primary"
                    >
                      {onboardingBusy ? "Добавляю" : "Добавить клиента"}
                    </button>
                  </div>
                </form>
              )}

              <div className="mads-ob-side">
                {onboardingResult && (
                  <section className="mads-card mads-ob-result" aria-label="Результат онбординга">
                    <div className="mads-card__top">
                      <h2 className="mads-h">Результат онбординга</h2>
                      <div className="mads-result__side">
                        <AdsStatus status={onboardingResult.status || "ok"} />
                        <button
                          type="button"
                          className="mads-close"
                          aria-label="Закрыть результат онбординга"
                          onClick={() => {
                            setOnboardingResult(null);
                            setCopiedYaml(false);
                          }}
                        >
                          <X size={18} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <dl>
                      {onboardingResult.project_id && (
                        <div>
                          <dt>ID проекта</dt>
                          <dd>
                            <code>{onboardingResult.project_id}</code>
                          </dd>
                        </div>
                      )}
                      {safeHttpsUrl(onboardingResult.drive_folder_url) && (
                        <div>
                          <dt>Папка Drive</dt>
                          <dd>
                            <a
                              href={safeHttpsUrl(onboardingResult.drive_folder_url)!}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {onboardingResult.drive_folder_id || "Открыть"}
                            </a>
                          </dd>
                        </div>
                      )}
                      {safeHttpsUrl(onboardingResult.sheet_url) && (
                        <div>
                          <dt>Таблица РНП</dt>
                          <dd>
                            <a
                              href={safeHttpsUrl(onboardingResult.sheet_url)!}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {onboardingResult.sheet_id || "Открыть"}
                            </a>
                          </dd>
                        </div>
                      )}
                    </dl>
                    {onboardingResult.tasks && onboardingResult.tasks.length > 0 && (
                      <div className="mads-ob-tasks">
                        <h3>Стартовые задачи</h3>
                        <ul>
                          {onboardingResult.tasks.map((task, idx) => (
                            <li key={`${idx}-${task}`}>{task}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {onboardingResult.yaml_snippet && (
                      <div className="mads-ob-yaml">
                        <div className="mads-ob-yaml__head">
                          <h3>Сниппет для projects.yaml</h3>
                          <button
                            type="button"
                            className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                            onClick={() => void copyYamlSnippet(onboardingResult.yaml_snippet!)}
                          >
                            {copiedYaml ? (
                              <>
                                <Check size={14} aria-hidden="true" /> Скопировано
                              </>
                            ) : (
                              <>
                                <Copy size={14} aria-hidden="true" /> Копировать
                              </>
                            )}
                          </button>
                        </div>
                        <pre>{onboardingResult.yaml_snippet}</pre>
                      </div>
                    )}
                  </section>
                )}

                <section>
                  <h2 className="mads-h">Добавленные клиенты</h2>
                  {onboardingRuns.length > 0 ? (
                    <ul className="mads-list">
                      {onboardingRuns.map((run) => (
                        <li key={run.id}>
                          <div className="mads-list__top">
                            <strong>{run.client_name}</strong>
                            <AdsStatus status={run.status} />
                          </div>
                          <small>
                            {run.project_id}, {formatStamp(run.created_at)}
                          </small>
                          {(run.drive_folder_id || run.sheet_id) && (
                            <div className="mads-ob-links">
                              {run.drive_folder_id && (
                                <a
                                  href={`https://drive.google.com/drive/folders/${encodeURIComponent(run.drive_folder_id)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  Папка Drive
                                </a>
                              )}
                              {run.sheet_id && (
                                <a
                                  href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(run.sheet_id)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  Таблица РНП
                                </a>
                              )}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="mads-card mads-empty">{emptyText("Пока никого не добавляли")}</div>
                  )}
                </section>
              </div>
            </div>
          </div>
        )}

        {data && tab === "outbox" && (
          <section className="mads-body">
            <div>
              <div className="mads-row">
                <h2 className="mads-h">Исходящие сообщения</h2>
                <StyledDropdown
                  value={outboxKind}
                  onChange={setOutboxKind}
                  className="mads-select"
                  options={OUTBOX_FILTERS}
                />
              </div>
              {messages.length > 0 ? (
                <ul className="mads-list">
                  {messages.map((msg) => (
                    <li key={msg.id}>
                      <div className="mads-list__top">
                        <strong>
                          {OUTBOX_LABELS[msg.kind] ?? msg.kind}
                          {msg.project_id ? `, ${nameOf(msg.project_id)}` : ""}
                        </strong>
                        <AdsStatus status={msg.status} />
                      </div>
                      <small>
                        {stamp(msg.created_at)}, #{msg.id}
                        {msg.chat_id ? ` · чат ${msg.chat_id}` : ""}
                      </small>
                      <pre>{msg.text}</pre>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="mads-card mads-empty">
                  {emptyText(outboxKind && outbox.length ? "Таких сообщений нет" : "Сообщений пока нет")}
                </div>
              )}
            </div>
          </section>
        )}

        {tab === "settings" && canConfigure && (
          <AdsSettings workspaceId={workspaceId} onSaved={() => void load()} />
        )}
      </main>
    </>
  );
}
