"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Calendar, ChevronDown, RefreshCw, X } from "lucide-react";
import AdsFunnel from "@/components/ads/AdsFunnel";
import AdsHeader from "@/components/ads/AdsHeader";
import AdsNote from "@/components/ads/AdsNote";
import AdsRoas from "@/components/ads/AdsRoas";
import AdsStatus from "@/components/ads/AdsStatus";
import StyledDropdown from "@/components/StyledDropdown";
import { formatAmount, formatPercent, formatStamp, formatTenge } from "@/lib/ads-format";
import {
  PERIODS,
  formatShortRange,
  nothingLoaded,
  periodDates,
  selectRows,
  type AdsLevel,
  type AdsParent,
  type AdsReport,
  type AdsRow,
} from "@/lib/ads-report";

type ProjectOption = { project_id: string; name: string };
/** projects: null, если список проектов не загрузился, а сам отчёт есть. */
type Response = { projects: ProjectOption[] | null; report: AdsReport };
type Query = {
  project: string;
  period: string;
  customFrom?: string;
  customTo?: string;
  refresh: number;
};

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function resolveQueryDates(query: Query): { from: string; to: string } {
  if (
    query.period === "custom" &&
    query.customFrom &&
    query.customTo &&
    ISO_DATE_RE.test(query.customFrom) &&
    ISO_DATE_RE.test(query.customTo)
  ) {
    return query.customFrom <= query.customTo
      ? { from: query.customFrom, to: query.customTo }
      : { from: query.customTo, to: query.customFrom };
  }
  return periodDates(query.period === "custom" ? "30" : query.period);
}

function CampaignPeriodDropdown({
  period,
  customFrom,
  customTo,
  onSelectPreset,
  onApplyCustom,
}: {
  period: string;
  customFrom?: string;
  customTo?: string;
  onSelectPreset: (period: string) => void;
  onApplyCustom: (from: string, to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [draftFrom, setDraftFrom] = useState("");
  const [draftTo, setDraftTo] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const todayIso = periodDates("1").to;
  const preset = PERIODS.find((p) => p.value === period);
  const label =
    period === "custom" && customFrom && customTo
      ? formatShortRange(customFrom, customTo)
      : (preset?.label ?? "30 дней");
  const showCustom = customOpen || period === "custom";
  const canApply = ISO_DATE_RE.test(draftFrom) && ISO_DATE_RE.test(draftTo);

  const toggleOpen = () => {
    if (!open) {
      const seed =
        period === "custom" && customFrom && customTo
          ? { from: customFrom, to: customTo }
          : periodDates(period === "custom" ? "30" : period);
      setDraftFrom(seed.from);
      setDraftTo(seed.to);
      setCustomOpen(period === "custom");
    }
    setOpen((v) => !v);
  };

  return (
    <div ref={rootRef} className="relative mads-select mads-select--period mads-period">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={toggleOpen}
        className="flex w-full items-center justify-between gap-2 border border-[var(--tg-border)] bg-[var(--tg-bg)] px-3 py-1.5 text-left text-xs font-medium text-[var(--tg-text)] hover:bg-[var(--tg-input)]"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Calendar size={14} aria-hidden="true" className="shrink-0 text-[var(--tg-hint)]" />
          <span className="truncate">{label}</span>
        </span>
        <ChevronDown
          size={14}
          aria-hidden="true"
          className={`shrink-0 text-[var(--tg-hint)] transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div className="mads-period__panel" role="group" aria-label="Период">
          {PERIODS.map((opt) => {
            const selected = period === opt.value && !customOpen;
            return (
              <button
                key={opt.value}
                type="button"
                aria-selected={selected}
                className="mads-period__opt"
                onClick={() => {
                  setCustomOpen(false);
                  setOpen(false);
                  onSelectPreset(opt.value);
                }}
              >
                {opt.label}
              </button>
            );
          })}
          <button
            type="button"
            aria-selected={showCustom}
            className="mads-period__opt"
            onClick={() => {
              if (!ISO_DATE_RE.test(draftFrom) || !ISO_DATE_RE.test(draftTo)) {
                const seed = periodDates(period === "custom" ? "30" : period);
                setDraftFrom(seed.from);
                setDraftTo(seed.to);
              }
              setCustomOpen(true);
            }}
          >
            Выбрать период
          </button>
          {showCustom && (
            <div className="mads-period__custom">
              <label>
                <span>С</span>
                <input
                  type="date"
                  className="mcat-input"
                  aria-label="Период с"
                  max={todayIso}
                  value={draftFrom}
                  onChange={(e) => setDraftFrom(e.target.value)}
                />
              </label>
              <label>
                <span>По</span>
                <input
                  type="date"
                  className="mcat-input"
                  aria-label="Период по"
                  max={todayIso}
                  value={draftTo}
                  onChange={(e) => setDraftTo(e.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={!canApply}
                className="mcat-btn mcat-btn--primary mcat-btn--sm"
                onClick={() => {
                  if (!canApply) return;
                  const [from, to] =
                    draftFrom <= draftTo ? [draftFrom, draftTo] : [draftTo, draftFrom];
                  onApplyCustom(from, to);
                  setOpen(false);
                }}
              >
                Применить
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const LEVELS: Array<{ key: AdsLevel; label: string }> = [
  { key: "campaigns", label: "Кампании" },
  { key: "adsets", label: "Группы" },
  { key: "ads", label: "Объявления" },
];

const roas = (value: number | null) => (value === null ? "—" : `${formatAmount(value)}x`);

const COLUMNS: Array<{
  key: keyof AdsRow;
  label: string;
  show: (row: AdsRow) => string;
  strong?: boolean;
}> = [
  { key: "spend", label: "Расход", show: (r) => formatTenge(r.spend), strong: true },
  { key: "impressions", label: "Показы", show: (r) => formatAmount(r.impressions) },
  { key: "reach", label: "Охват", show: (r) => formatAmount(r.reach) },
  { key: "clicks", label: "Клики", show: (r) => formatAmount(r.clicks) },
  { key: "ctr", label: "CTR", show: (r) => formatPercent(r.ctr) },
  { key: "cpc", label: "CPC", show: (r) => formatTenge(r.cpc) },
  { key: "leads", label: "Лиды", show: (r) => formatAmount(r.leads), strong: true },
  { key: "lead_rate", label: "Клик → лид", show: (r) => formatPercent(r.lead_rate) },
  { key: "cpl", label: "Цена лида", show: (r) => formatTenge(r.cpl) },
  { key: "qualified", label: "Квал.", show: (r) => formatAmount(r.qualified), strong: true },
  { key: "qualified_rate", label: "Лид → квал.", show: (r) => formatPercent(r.qualified_rate) },
  { key: "cpql", label: "Цена квал.", show: (r) => formatTenge(r.cpql) },
  { key: "purchases", label: "Продажи", show: (r) => formatAmount(r.purchases), strong: true },
  { key: "purchase_rate", label: "Квал. → продажа", show: (r) => formatPercent(r.purchase_rate) },
  { key: "cac", label: "Цена продажи", show: (r) => formatTenge(r.cac) },
  { key: "revenue", label: "Доход", show: (r) => formatTenge(r.revenue), strong: true },
  { key: "roas", label: "ROAS", show: (r) => roas(r.roas) },
];

const BUDGET_NOTE: Record<string, string> = {
  adsets: "сумма групп",
  campaign: "у кампании",
  lifetime: "на весь срок",
};

function Budget({ row }: { row: AdsRow }) {
  const note = row.budget_scope ? BUDGET_NOTE[row.budget_scope] : undefined;
  return (
    <>
      {row.daily_budget !== null ? formatTenge(row.daily_budget) : note ? null : "—"}
      {note ? <small>{note}</small> : null}
    </>
  );
}

export default function AdsCampaignsPanel({
  workspaceId,
  role,
  analyticsEnabled = true,
}: {
  workspaceId: string;
  role: "admin" | "manager" | "viewer";
  analyticsEnabled?: boolean;
}) {
  const [query, setQuery] = useState<Query>({ project: "", period: "30", refresh: 0 });
  const [answer, setAnswer] = useState<{ query: Query; error: string | null } | null>(null);
  const [data, setData] = useState<{ report: AdsReport } | null>(null);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [level, setLevel] = useState<AdsLevel>("campaigns");
  const [parent, setParent] = useState<AdsParent | null>(null);
  const [sort, setSort] = useState<{ key: keyof AdsRow; desc: boolean }>({ key: "spend", desc: true });

  useEffect(() => {
    const abort = new AbortController();
    const { from, to } = resolveQueryDates(query);
    const params = new URLSearchParams({ workspaceId, date_from: from, date_to: to });
    if (query.project) params.set("project_id", query.project);
    if (query.refresh) params.set("refresh", "true");

    fetch(`/api/ads/report?${params}`, { cache: "no-store", signal: abort.signal })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as (Response & { error?: string }) | null;
        if (abort.signal.aborted) return;
        if (!res.ok || !json?.report) {
          throw new Error(json?.error || `Ошибка HTTP ${res.status}: ответ не прочитан`);
        }
        setData({ report: json.report });
        // Список не загрузился: оставляем прежний, иначе фильтр потеряет название проекта
        if (json.projects) setProjects(json.projects);
        setAnswer({ query, error: null });
      })
      .catch((err: unknown) => {
        if (abort.signal.aborted) return;
        setAnswer({ query, error: err instanceof Error ? err.message : "Ошибка загрузки" });
      });
    // Быстро сменили фильтр: ответ на старый запрос не должен перекрыть новый
    return () => abort.abort();
  }, [workspaceId, query]);

  const loading = answer?.query !== query;
  const error = loading ? null : (answer?.error ?? null);
  // После ошибки прежние цифры относятся к другому запросу, их не показываем
  const report = error ? null : (data?.report ?? null);

  const change = (next: Partial<Query>) => {
    setQuery((prev) => ({ ...prev, refresh: 0, ...next }));
    if (next.project !== undefined) setParent(null);
  };
  const openLevel = (next: AdsLevel) => {
    setLevel(next);
    if (next === "campaigns" || (next === "adsets" && parent?.level === "adsets")) setParent(null);
  };
  const drill = (row: AdsRow) => {
    if (level === "ads") return;
    setParent({ level, id: row.id, name: row.name });
    setLevel(level === "campaigns" ? "adsets" : "ads");
  };

  const rows = useMemo(
    () => (report ? selectRows(report[level], parent, sort) : []),
    [report, level, parent, sort]
  );

  const totals = report?.totals;
  const manyProjects = !query.project && projects.length > 1;
  const allFailed = Boolean(report && nothingLoaded(report));

  const tiles: Array<[string, string]> = totals
    ? [
        ["Лиды", formatAmount(totals.leads)],
        ["Квал. лиды", formatAmount(totals.qualified)],
        ["Продажи", formatAmount(totals.purchases)],
        ["Цена лида", formatTenge(totals.cpl)],
        ["Цена квал. лида", formatTenge(totals.cpql)],
        ["Цена продажи", formatTenge(totals.cac)],
      ]
    : [];

  return (
    <>
      <AdsHeader active="/ads/campaigns" canEdit={role !== "viewer"} analyticsEnabled={analyticsEnabled} />

      <main className="mcat-wrap mads-main mads-wide">
        <div className="mads-title">
          <div>
            <h1>Реклама</h1>
            <p>
              {report?.mock
                ? "Тестовый режим: цифры не настоящие"
                : report
                  ? `${formatStamp(report.period.from)} – ${formatStamp(report.period.to)}, от показа до продажи`
                  : "От показа до продажи"}
            </p>
          </div>
          <div className="mads-title__side">
            <StyledDropdown
              value={query.project}
              onChange={(project) => change({ project })}
              className="mads-select"
              options={[
                { value: "", label: "Все проекты" },
                ...projects.map((p) => ({ value: p.project_id, label: p.name })),
              ]}
            />
            <CampaignPeriodDropdown
              period={query.period}
              customFrom={query.customFrom}
              customTo={query.customTo}
              onSelectPreset={(period) => change({ period, customFrom: undefined, customTo: undefined })}
              onApplyCustom={(customFrom, customTo) =>
                change({ period: "custom", customFrom, customTo })
              }
            />
            <button
              type="button"
              onClick={() => change({ refresh: Date.now() })}
              disabled={loading}
              aria-label="Обновить"
              className="mcat-btn mcat-btn--quiet"
            >
              <RefreshCw size={15} aria-hidden="true" className={loading ? "mads-spin" : undefined} />
            </button>
          </div>
        </div>

        <div className="mads-notes">
          {error && <AdsNote tone="error">{error}</AdsNote>}
          {report?.errors.map((item) => (
            <AdsNote key={item.project_id} tone="error">
              <strong>{item.project_name} не учтён в итогах.</strong> {item.error}
            </AdsNote>
          ))}
          {report?.foreign_sales.map((item) => (
            <AdsNote key={item.currency} tone="error">
              <strong>Доход и ROAS могут быть неверными.</strong> Продажи в {item.currency} сложены с тенге без
              пересчёта: {formatAmount(item.purchases)} на {formatAmount(item.revenue, item.currency)}.
            </AdsNote>
          ))}
        </div>

        {!report && loading && (
          <div className="mads-body" role="status" aria-label="Загружаю данные">
            <div className="mads-skeleton" />
            <div className="mads-skeleton" />
          </div>
        )}

        {report && totals && !allFailed && (
          <div className="mads-body mads-report" aria-busy={loading}>
            <section className="mads-summary" aria-label="Итоги периода">
              <AdsFunnel totals={totals} />
              <AdsRoas totals={totals} />
              <dl className="mads-tiles">
                {tiles.map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <section>
              <div className="mads-row">
                <nav className="mcat-tabs" aria-label="Уровень">
                  {LEVELS.map(({ key, label }) => (
                    <button
                      key={key}
                      type="button"
                      className="mcat-tab"
                      aria-pressed={level === key}
                      onClick={() => openLevel(key)}
                    >
                      {label}
                      <span>{report[key].length}</span>
                    </button>
                  ))}
                </nav>
                {parent && (
                  <button type="button" className="mads-filter" onClick={() => setParent(null)}>
                    <span>
                      {parent.level === "campaigns" ? "Кампания" : "Группа"}: {parent.name}
                    </span>
                    <X size={15} aria-label="Сбросить" />
                  </button>
                )}
              </div>

              {rows.length > 0 ? (
                <div className="mads-table mads-ads" tabIndex={0} role="region" aria-label="Показатели">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Название</th>
                        <th scope="col">Статус</th>
                        {level !== "ads" && (
                          <th scope="col" className="is-num">
                            Бюджет в день
                          </th>
                        )}
                        {COLUMNS.map(({ key, label }) => {
                          const active = sort.key === key;
                          const Arrow = sort.desc ? ArrowDown : ArrowUp;
                          return (
                            <th
                              key={key}
                              scope="col"
                              className="is-num"
                              aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined}
                            >
                              <button
                                type="button"
                                onClick={() => setSort({ key, desc: active ? !sort.desc : true })}
                              >
                                {active && <Arrow size={13} aria-hidden="true" />}
                                {label}
                              </button>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={`${row.project_id}-${row.id}`}>
                          <th scope="row">
                            {level === "ads" ? (
                              row.name
                            ) : (
                              <button type="button" onClick={() => drill(row)}>
                                {row.name}
                              </button>
                            )}
                            {manyProjects && <small>{row.project_name}</small>}
                          </th>
                          <td>{row.status ? <AdsStatus status={row.status} /> : "—"}</td>
                          {level !== "ads" && (
                            <td className="is-num">
                              <Budget row={row} />
                            </td>
                          )}
                          {COLUMNS.map(({ key, show, strong }) => (
                            <td key={key} className={`is-num ${strong ? "is-strong" : ""}`}>
                              {show(row)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="mads-card mads-empty">
                  {parent ? "Внутри пока ничего не показывалось" : "За этот период рекламы не было"}
                </div>
              )}

              <p className="mads-foot">
                Продажи считаются по дате обращения лида.
                {report.other.leads > 0 &&
                  ` Без рекламной метки, в итоги не входят: лиды ${formatAmount(report.other.leads)}, продажи ${formatAmount(report.other.purchases)} на ${formatTenge(report.other.revenue)}.`}
                {report.unplaced_leads > 0 &&
                  ` Есть в итогах, но не в таблице: лиды ${formatAmount(report.unplaced_leads)}, их кампаний в кабинете уже нет.`}
                {report.rates.map(
                  (r) =>
                    ` Курс: 1 ${r.currency} = ${formatAmount(r.rate, "KZT")}${r.date ? `, Нацбанк РК, ${formatStamp(r.date)}` : ", задан вручную"}.`
                )}
              </p>
            </section>
          </div>
        )}
      </main>
    </>
  );
}
