"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Calendar, ChevronDown, Plus, Send, X } from "lucide-react";
import { periodDates } from "@/lib/ads-report";
import AdminLogoutButton from "@/components/AdminLogoutButton";
import AdsNote from "@/components/ads/AdsNote";
import AuditNotes from "@/components/AuditNotes";
import StyledDropdown from "@/components/StyledDropdown";
import { useDialog } from "@/lib/use-dialog";

type Role = "admin" | "manager" | "viewer";
type TabKey = "dashboard" | "creatives" | "leads" | "capi";
type ChartMetric = "spend" | "revenue" | "leads" | "romi_pct";

type ProjectInfo = {
  project_id: string;
  name: string;
  meta_ad_account_id?: string | null;
  crm_type?: string;
};

type FunnelStage = {
  key: string;
  label: string;
  count: number;
  cost: number | null;
  conversion_pct: number;
};

type RegionRow = {
  region: string;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  purchases: number;
  revenue: number;
  cpl: number | null;
  share_pct: number;
};

type AccountRow = {
  project_id: string;
  name: string;
  meta_ad_account_id: string;
  crm_type: string;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  cpl: number | null;
  qualified_leads: number;
  purchases: number;
  revenue: number;
  roi_pct: number;
  romi_pct: number;
};

type DailyPoint = {
  date: string;
  spend: number;
  impressions?: number;
  clicks?: number;
  leads: number;
  purchases: number;
  revenue: number;
  romi_pct: number;
};

type CreativeItem = {
  project_id: string;
  project_name: string;
  ad_id: string;
  ad_name: string;
  campaign_name: string;
  offer: string;
  audience: string;
  copy_text: string;
  preview_url: string;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  cpl: number | null;
  qualified_leads: number;
  cost_per_qualified: number | null;
  purchases: number;
  revenue: number;
  roi_pct: number;
  romi_pct: number;
  funnel: FunnelStage[];
};

type LeadRow = {
  id: number;
  project_id: string;
  project_name?: string;
  source: string;
  crm_mode: "crm" | "manual";
  lead_name: string | null;
  phone: string | null;
  region: string | null;
  ad_id: string | null;
  ad_name: string | null;
  stage: "new" | "in_progress" | "qualified" | "won" | "lost";
  stage_label?: string;
  value: number;
  capi_status: string;
  capi_error: string | null;
  within_attribution_window?: boolean;
  created_at: string;
};

type DeliveryRow = {
  id: number;
  event_id: string;
  project_id: string;
  event_name: string;
  value: number;
  currency: string;
  status: string;
  attempts: number;
  last_error: string | null;
  updated_at: string;
};

type OverviewResponse = {
  reachable: boolean;
  serviceUrl: string;
  health?: { mock_mode?: boolean; dry_run?: boolean } | null;
  healthError: string | null;
  apiError?: string | null;
  projects: ProjectInfo[];
  dashboard: {
    attribution_window_days: number;
    period: { from: string; to: string };
    totals: {
      spend: number;
      impressions: number;
      clicks: number;
      leads: number;
      cpl: number | null;
      qualified_leads: number;
      cost_per_qualified: number | null;
      purchases: number;
      revenue: number;
      roi_pct: number;
      romi_pct: number;
    };
    funnel_stages: FunnelStage[];
    by_region: RegionRow[];
    by_account: AccountRow[];
    daily: DailyPoint[];
    errors?: Array<{ project_id: string; error: string }>;
  } | null;
  creatives: {
    items: CreativeItem[];
    daily: DailyPoint[];
  } | null;
  leads: {
    count: number;
    total?: number;
    offset?: number;
    limit?: number;
    has_more?: boolean;
    items: LeadRow[];
  } | null;
  capi: {
    summary: {
      total: number;
      qualified_sent: number;
      purchases_sent: number;
      sent_count?: number;
      success_count: number;
      error_count: number;
      mock_count: number;
      dry_run_count: number;
    };
    error_reasons: Array<{ reason: string; count: number }>;
    deliveries: DeliveryRow[];
  } | null;
};

function fmtKzt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `${Math.round(val).toLocaleString("ru-RU")} ₸`;
}

function fmtNum(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return Math.round(val).toLocaleString("ru-RU");
}

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return `${val > 0 ? "+" : ""}${val.toFixed(1)}%`;
}

function safeImageUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

const LEADS_PAGE_SIZE = 50;

const SOURCE_OPTIONS = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "instagram", label: "Instagram" },
  { value: "web", label: "Сайт" },
  { value: "meta_leadgen", label: "Meta Lead Ads" },
  { value: "crm", label: "CRM" },
];

const STAGE_OPTIONS = [
  { value: "new", label: "Новый лид" },
  { value: "in_progress", label: "В работе" },
  { value: "qualified", label: "Квалифицированный лид" },
  { value: "won", label: "Продажа" },
  { value: "lost", label: "Отказ" },
];

const CAPI_STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  sent: { label: "Принято Meta", cls: "maudit-tag--ok is-ok" },
  duplicate: { label: "Уже отправляли", cls: "" },
  mock: { label: "Тест", cls: "mteam-tag--accent" },
  dry_run: { label: "Проверка без отправки", cls: "mteam-tag--accent" },
  failed: { label: "Ошибка", cls: "mteam-tag--bad" },
  out_of_window: { label: "Старше 7 дней", cls: "" },
  not_sent: { label: "Не отправлено", cls: "" },
  disabled: { label: "Отправка выключена", cls: "" },
};

const EVENT_LABELS: Record<string, string> = {
  Lead: "Квал. лид",
  LeadSubmitted: "Квал. лид",
  QualifiedLead: "Квал. лид",
  Purchase: "Продажа",
};

const CRM_LABELS: Record<string, string> = {
  none: "без CRM",
  altegio: "Altegio",
  amocrm: "amoCRM",
  bitrix24: "Bitrix24",
  mock: "тестовые данные",
};

const SOURCE_LABELS: Record<string, string> = {
  ...Object.fromEntries(SOURCE_OPTIONS.map((o) => [o.value, o.label])),
  altegio: "Altegio",
  amocrm: "amoCRM",
  bitrix24: "Bitrix24",
  mock: "Тест",
};

const NO_CONNECTION = "Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.";

function capiNote(capi?: { status?: string; error?: string }): string {
  if (!capi?.status) return "";
  if (capi.status === "disabled") return " Отправка в Meta для проекта выключена.";
  const label = CAPI_STATUS_BADGE[capi.status]?.label ?? capi.status;
  return ` Meta: ${label}${capi.error ? ` (${capi.error})` : ""}.`;
}

type SyncProject = Partial<Record<"sent" | "failed" | "mock" | "dry_run", unknown[]>>;
type SyncResponse = {
  error?: string;
  result?: { projects?: Record<string, SyncProject>; errors?: Record<string, string> };
};

function syncNote({ result }: SyncResponse): { ok: boolean; text: string } {
  const projects = result?.projects ?? {};
  const errors = Object.keys(result?.errors ?? {});
  if (!Object.keys(projects).length && !errors.length) {
    return { ok: false, text: "Отправка в Meta для проекта выключена, ничего не ушло." };
  }
  const total = (key: keyof SyncProject) =>
    Object.values(projects).reduce((n, p) => n + (p[key]?.length ?? 0), 0);
  // Проект с недоставленными событиями есть в обоих списках, второй раз его не считаем
  const failed = total("failed") + errors.filter((id) => !projects[id]).length;
  const sent = total("sent");
  const test = total("mock") + total("dry_run");
  if (failed) return { ok: false, text: `Ушло в Meta: ${sent}, с ошибкой: ${failed}.` };
  if (test) return { ok: true, text: `Тестовый режим: событий ${test}, в Meta не отправляли.` };
  return { ok: true, text: sent ? `Ушло в Meta: ${sent}.` : "Новых событий для Meta нет." };
}

function fmtDay(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
}

/** Сервис отдаёт время в UTC, показываем местное. */
function fmtTime(iso: string): string {
  const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso.replace(" ", "T")}Z`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

const CHART_METRICS: Array<[ChartMetric, string]> = [
  ["revenue", "Выручка"],
  ["spend", "Расход"],
  ["leads", "Лиды"],
  ["romi_pct", "ROMI"],
];

function DailyChart({ points, metric }: { points: DailyPoint[]; metric: ChartMetric }) {
  const [active, setActive] = useState<number | null>(null);
  if (!points.length) return <p className="mads-empty">За выбранный период данных нет</p>;

  const fmt = (v: number) => (metric === "romi_pct" ? fmtPct(v) : metric === "leads" ? fmtNum(v) : fmtKzt(v));
  const vals = points.map((p) => Number(p[metric] ?? 0));
  const min = Math.min(0, ...vals);
  const max = Math.max(0, ...vals);
  const span = max - min || 1;
  // Проценты от размеров графика: так он тянется под любую ширину
  const x = (i: number) => (points.length === 1 ? 50 : (i / (points.length - 1)) * 100);
  const y = (v: number) => 100 - ((v - min) / span) * 100;
  const line = vals.map((v, i) => `${i ? "L" : "M"}${x(i)} ${y(v)}`).join("");
  const cur = active !== null && active < points.length ? active : null;
  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    setActive(Math.round(share * (points.length - 1)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    setActive((i) => Math.min(points.length - 1, Math.max(0, (i ?? (step > 0 ? -1 : points.length)) + step)));
  };
  const label = CHART_METRICS.find(([m]) => m === metric)?.[1];

  return (
    <div>
      <p className="mana-chart__read" aria-live="polite">
        {cur !== null ? (
          <>
            <strong>{fmt(vals[cur])}</strong> {fmtDay(points[cur].date)}
          </>
        ) : (
          <>
            <strong>{fmt(Math.max(...vals))}</strong> {metric === "spend" ? "самый дорогой" : "лучший"} день,{" "}
            {fmtDay(points[vals.indexOf(Math.max(...vals))].date)}
          </>
        )}
      </p>
      <div
        className="mana-chart"
        role="group"
        tabIndex={0}
        aria-label={`${label} по дням. Стрелки влево и вправо переключают день`}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={onKey}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="mana-chart__area" d={`${line}L${x(points.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} />
          <path className="mana-chart__zero" d={`M0 ${y(0)}H100`} />
          {points.length > 1 && <path className="mana-chart__line" d={line} />}
        </svg>
        {cur !== null && <i className="mana-chart__cross" style={{ left: `${x(cur)}%` }} />}
        {(cur !== null || points.length === 1) && (
          <i className="mana-chart__dot" style={{ left: `${x(cur ?? 0)}%`, top: `${y(vals[cur ?? 0])}%` }} />
        )}
      </div>
      <div className="mana-chart__axis" aria-hidden="true">
        <span>{fmtDay(points[0].date)}</span>
        {points.length > 1 && <span>{fmtDay(points[points.length - 1].date)}</span>}
      </div>
    </div>
  );
}

function shortAdAccountId(id: string): string {
  const clean = id.replace(/^act_/, "").trim();
  if (clean.length > 6) return `act_…${clean.slice(-4)}`;
  return `act_${clean}`;
}

function fmtShortRange(from: string, to: string): string {
  const parse = (iso: string) => {
    const [y, m, d] = iso.slice(0, 10).split("-");
    return y && m && d ? { y, m, d } : null;
  };
  const a = parse(from);
  const b = parse(to);
  if (!a || !b) return `${from} – ${to}`;
  if (a.y !== b.y) return `${a.d}.${a.m}.${a.y.slice(-2)} – ${b.d}.${b.m}.${b.y.slice(-2)}`;
  return `${a.d}.${a.m} – ${b.d}.${b.m}`;
}

/** Быстрые периоды в выпадающем списке «Аналитики». «all» — 3 года: глубже Meta Ads Insights API не отдаёт. */
const PERIOD_PRESETS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "7", label: "7 дней" },
  { value: "14", label: "14 дней" },
  { value: "30", label: "30 дней" },
  { value: "90", label: "90 дней" },
  { value: "365", label: "За год" },
  { value: "all", label: "За всё время" },
];

function PeriodDropdown({
  activePreset,
  dateFrom,
  dateTo,
  onSelectPreset,
  onChangeFrom,
  onChangeTo,
}: {
  activePreset: string | undefined;
  dateFrom: string;
  dateTo: string;
  onSelectPreset: (preset: string) => void;
  onChangeFrom: (value: string) => void;
  onChangeTo: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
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

  const showCustom = customOpen || !activePreset;
  const label = activePreset
    ? (PERIOD_PRESETS.find((p) => p.value === activePreset)?.label ?? fmtShortRange(dateFrom, dateTo))
    : fmtShortRange(dateFrom, dateTo);

  return (
    <div ref={rootRef} className="relative mads-select mana-period">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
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
        <div className="mana-period__panel" role="group" aria-label="Период">
          {PERIOD_PRESETS.map((preset) => {
            const selected = activePreset === preset.value && !customOpen;
            return (
              <button
                key={preset.value}
                type="button"
                aria-selected={selected}
                className="mana-period__opt"
                onClick={() => {
                  onSelectPreset(preset.value);
                  setCustomOpen(false);
                  setOpen(false);
                }}
              >
                {preset.label}
              </button>
            );
          })}
          <button
            type="button"
            aria-selected={showCustom}
            className="mana-period__opt"
            onClick={() => setCustomOpen(true)}
          >
            Свой период
          </button>
          {showCustom && (
            <div className="mana-period__custom">
              <label>
                <span>С</span>
                <input
                  type="date"
                  className="mcat-input"
                  aria-label="Период с"
                  value={dateFrom}
                  onChange={(e) => onChangeFrom(e.target.value)}
                />
              </label>
              <label>
                <span>По</span>
                <input
                  type="date"
                  className="mcat-input"
                  aria-label="Период по"
                  value={dateTo}
                  onChange={(e) => onChangeTo(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                onClick={() => setOpen(false)}
              >
                Готово
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Funnel({ stages }: { stages: FunnelStage[] }) {
  return (
    <dl className="mteam-stats mana-funnel">
      {stages.map((st) => (
        <div key={st.key}>
          <dt>{st.label}</dt>
          <dd>{fmtNum(st.count)}</dd>
          <dd>
            {st.cost !== null && `${fmtKzt(st.cost)} за каждого · `}
            {st.conversion_pct}%
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function CapiAnalyticsPanel({
  workspaceId,
  role,
  hideLogout = false,
  adsHref,
}: {
  workspaceId: string;
  role: Role;
  hideLogout?: boolean;
  adsHref?: string;
}) {
  const initRange = useMemo(() => periodDates("14"), []);
  const [tab, setTab] = useState<TabKey>("dashboard");
  const [selectedProject, setSelectedProject] = useState("");
  const [dateFrom, setDateFrom] = useState(initRange.from);
  const [dateTo, setDateTo] = useState(initRange.to);
  const [chartMetric, setChartMetric] = useState<ChartMetric>("revenue");

  // Фильтры и пагинация раздела «Лиды»
  const [leadStageFilter, setLeadStageFilter] = useState("");
  const [leadCapiFilter, setLeadCapiFilter] = useState("");
  const [leadSearch, setLeadSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [leadsPage, setLeadsPage] = useState({ filter: "", offset: 0 });
  // Страница действует только для фильтра, при котором её открыли: с новым фильтром список сразу с начала
  const leadsFilter = JSON.stringify([
    workspaceId,
    selectedProject,
    dateFrom,
    dateTo,
    leadStageFilter,
    leadCapiFilter,
    debouncedSearch,
  ]);
  const leadsOffset = leadsPage.filter === leadsFilter ? leadsPage.offset : 0;
  const setLeadsOffset = (offset: number) => setLeadsPage({ filter: leadsFilter, offset });
  const [draftStages, setDraftStages] = useState<Record<number, string>>({});
  const [draftValues, setDraftValues] = useState<Record<number, string>>({});
  const [savingLeadId, setSavingLeadId] = useState<number | null>(null);

  // Модалка ручного создания заявки (для проектов без CRM)
  const [createOpen, setCreateOpen] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [newLead, setNewLead] = useState({
    project_id: "",
    name: "",
    phone: "",
    source: "whatsapp",
    region: "",
    ad_id: "",
    ad_name: "",
    stage: "new",
    value: "",
  });

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(leadSearch.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [leadSearch]);

  // Фильтры раздела «Отправка в Meta (CAPI)»
  const [capiLogFilter, setCapiLogFilter] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);

  // Модалка превью креатива
  const [activeCreative, setActiveCreative] = useState<CreativeItem | null>(null);

  const closeCreate = useCallback(() => setCreateOpen(false), []);
  const closeCreative = useCallback(() => setActiveCreative(null), []);

  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Прокручивается сам раздел: без фокуса на нём не работают PageDown и пробел
  const pageRef = useRef<HTMLElement>(null);
  useEffect(() => pageRef.current?.focus({ preventScroll: true }), []);
  const createRef = useDialog<HTMLFormElement>(createOpen, createBusy ? null : closeCreate, pageRef);
  const creativeRef = useDialog<HTMLDivElement>(activeCreative !== null, closeCreative, pageRef);

  // Ответ на устаревший запрос не должен заменить свежий
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams({ workspaceId });
      if (selectedProject) p.set("project_id", selectedProject);
      if (dateFrom) p.set("date_from", dateFrom);
      if (dateTo) p.set("date_to", dateTo);
      if (leadStageFilter) p.set("stage", leadStageFilter);
      if (leadCapiFilter) p.set("capi_status", leadCapiFilter);
      if (debouncedSearch) p.set("q", debouncedSearch);
      if (capiLogFilter) p.set("capi_log_status", capiLogFilter);
      p.set("leads_offset", String(leadsOffset));
      p.set("leads_limit", String(LEADS_PAGE_SIZE));

      const res = await fetch(`/api/analytics/overview?${p.toString()}`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as OverviewResponse & { error?: string };
      if (seq !== loadSeq.current) return;
      if (!res.ok) {
        setError(json.error || "Не удалось загрузить аналитику. Попробуйте ещё раз.");
        return;
      }
      setData(json);
    } catch {
      if (seq === loadSeq.current) setError(NO_CONNECTION);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [
    workspaceId,
    selectedProject,
    dateFrom,
    dateTo,
    leadStageFilter,
    leadCapiFilter,
    debouncedSearch,
    capiLogFilter,
    leadsOffset,
  ]);

  // После сохранения обновляем список по текущим фильтрам, даже если их сменили, пока шёл запрос
  const latestLoad = useRef(load);
  useEffect(() => {
    latestLoad.current = load;
    void load();
  }, [load]);

  const applyRange = (preset: string) => {
    const r = periodDates(preset);
    setDateFrom(r.from);
    setDateTo(r.to);
  };

  const applyLeadStage = async (lead: LeadRow) => {
    if (role === "viewer") return;
    const nextStage = draftStages[lead.id] || lead.stage;
    const rawVal = draftValues[lead.id];
    const numVal = rawVal !== undefined && rawVal !== "" ? Number(rawVal) : lead.value;
    setSavingLeadId(lead.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/analytics/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          stage: nextStage,
          value: Number.isFinite(numVal) && numVal >= 0 ? numVal : undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        capi?: { status?: string; error?: string };
      };
      if (!res.ok) {
        setError(json.error || "Не удалось обновить статус заявки");
        return;
      }
      setNotice(`Заявка «${lead.lead_name || `#${lead.id}`}» сохранена.${capiNote(json.capi)}`);
      setDraftStages((prev) => {
        const next = { ...prev };
        delete next[lead.id];
        return next;
      });
      setDraftValues((prev) => {
        const next = { ...prev };
        delete next[lead.id];
        return next;
      });
      await latestLoad.current();
    } catch {
      setError(NO_CONNECTION);
    } finally {
      setSavingLeadId(null);
    }
  };

  const runCapiSync = async () => {
    if (role === "viewer") return;
    setSyncBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/analytics/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, projectId: selectedProject || undefined }),
      });
      const json = (await res.json().catch(() => ({}))) as SyncResponse;
      if (!res.ok) {
        setError(json.error || "Не удалось отправить события в Meta");
      } else {
        // Сначала обновляем: загрузка стирает прошлую ошибку
        await latestLoad.current();
        const note = syncNote(json);
        if (note.ok) setNotice(note.text);
        else setError(note.text);
      }
    } catch {
      setError(NO_CONNECTION);
    } finally {
      setSyncBusy(false);
    }
  };

  const openCreateModal = () => {
    setCreateError(null);
    setNewLead((prev) => ({
      ...prev,
      project_id: selectedProject || prev.project_id || data?.projects?.[0]?.project_id || "",
    }));
    setCreateOpen(true);
  };

  const submitNewLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (role === "viewer") return;
    if (!newLead.project_id) {
      setCreateError("Выберите проект");
      return;
    }
    const rawVal = newLead.value.trim();
    const numVal = rawVal === "" ? 0 : Number(rawVal);
    if (!Number.isFinite(numVal) || numVal < 0) {
      setCreateError("Сумма должна быть неотрицательным числом");
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/analytics/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          project_id: newLead.project_id,
          name: newLead.name.trim() || undefined,
          phone: newLead.phone.trim() || undefined,
          source: newLead.source,
          region: newLead.region.trim() || undefined,
          ad_id: newLead.ad_id.trim() || undefined,
          ad_name: newLead.ad_name.trim() || undefined,
          stage: newLead.stage,
          value: numVal,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        lead?: { id?: number };
        capi?: { status?: string; error?: string };
      };
      if (!res.ok) {
        setCreateError(json.error || "Не удалось создать заявку");
        return;
      }
      setNotice(`Заявка добавлена.${capiNote(json.capi)}`);
      setCreateOpen(false);
      setNewLead({
        project_id: selectedProject || newLead.project_id,
        name: "",
        phone: "",
        source: "whatsapp",
        region: "",
        ad_id: "",
        ad_name: "",
        stage: "new",
        value: "",
      });
      setLeadsOffset(0);
      await latestLoad.current();
    } catch {
      setCreateError(NO_CONNECTION);
    } finally {
      setCreateBusy(false);
    }
  };

  const totals = data?.dashboard?.totals;
  const maxRegionLeads = Math.max(1, ...(data?.dashboard?.by_region || []).map((r) => r.leads));
  const leadsTotal = data?.leads?.total ?? data?.leads?.count ?? 0;
  const leadsItemsCount = data?.leads?.items?.length ?? 0;
  const leadsShownFrom = leadsItemsCount > 0 ? leadsOffset + 1 : 0;
  const leadsShownTo = leadsOffset + leadsItemsCount;
  const leadsHasPrev = leadsOffset > 0;
  const leadsHasNext = Boolean(data?.leads?.has_more ?? leadsShownTo < leadsTotal);

  const activePreset = PERIOD_PRESETS.find((preset) => {
    const r = periodDates(preset.value);
    return r.from === dateFrom && r.to === dateTo;
  })?.value;
  const projectName = (id: string) => data?.projects?.find((p) => p.project_id === id)?.name || id;
  const count = (n: number | undefined) => (data ? <span>{n ?? 0}</span> : null);
  const canEdit = role !== "viewer";
  const problems = [
    data && !data.reachable && data.healthError
      ? `Сервис аналитики недоступен: ${data.healthError}. Проверьте COOL_TRAFFIC_URL (${data.serviceUrl}).`
      : null,
    data?.apiError,
    ...(data?.dashboard?.errors || []).map(
      (item) => `${projectName(item.project_id)}: расходы Meta не загрузились, итоги неполные. ${item.error}`
    ),
  ].filter((x): x is string => Boolean(x));

  return (
    <>
      <section ref={pageRef} tabIndex={-1} className="maudit-page" aria-label="Аналитика и CAPI">
        <div className="maudit-wrap">
          <header className="maudit-head">
            <div>
              <h1>Аналитика и CAPI</h1>
              <p>Сколько потратили, сколько заработали и что ушло в Meta. Суммы в тенге</p>
            </div>
            <div className="mteam-actions">
              {adsHref && (
                <a href={adsHref} className="mcat-btn mcat-btn--quiet">
                  Пульт рекламы
                </a>
              )}
              {!hideLogout && <AdminLogoutButton />}
            </div>
          </header>

          <div className="mana-toolbar">
            <div className="mcat-tabs" role="group" aria-label="Раздел аналитики">
              {(
                [
                  ["dashboard", "Сводка", null],
                  ["creatives", "Объявления", count(data?.creatives?.items?.length)],
                  ["leads", "Заявки", count(leadsTotal)],
                  ["capi", "Отправка в Meta", count(data?.capi?.summary?.total)],
                ] as Array<[TabKey, string, React.ReactNode]>
              ).map(([key, label, n]) => (
                <button
                  key={key}
                  type="button"
                  className="mcat-tab"
                  aria-pressed={tab === key}
                  onClick={() => setTab(key)}
                >
                  {label}
                  {n}
                </button>
              ))}
            </div>
            <div className="mana-toolbar__controls">
              <PeriodDropdown
                activePreset={activePreset}
                dateFrom={dateFrom}
                dateTo={dateTo}
                onSelectPreset={applyRange}
                onChangeFrom={setDateFrom}
                onChangeTo={setDateTo}
              />
              <StyledDropdown
                value={selectedProject}
                onChange={setSelectedProject}
                className="mads-select"
                options={[
                  { value: "", label: "Все проекты" },
                  ...(data?.projects || []).map((p) => ({ value: p.project_id, label: p.name })),
                ]}
              />
            </div>
          </div>

          <AuditNotes
            error={error}
            notice={notice}
            onClose={() => {
              setError(null);
              setNotice(null);
            }}
          />
          {problems.map((text) => (
            <AdsNote key={text} tone="error">
              {text}
            </AdsNote>
          ))}

          {!data && loading && (
            <div className="mads-skeleton" role="status" aria-label="Загружаем аналитику" />
          )}

          {data && tab === "dashboard" && (
            <div className="maudit-tab mana-body" aria-busy={loading}>
              {totals ? (
                <dl className="mteam-stats mana-stats">
                  {[
                    ["Расход", fmtKzt(totals.spend)],
                    ["Выручка", fmtKzt(totals.revenue)],
                    ["Продажи", fmtNum(totals.purchases)],
                    ["ROI", fmtPct(totals.roi_pct)],
                    ["ROMI", fmtPct(totals.romi_pct)],
                    ["Показы", fmtNum(totals.impressions)],
                    ["Клики", fmtNum(totals.clicks)],
                    ["Лиды", fmtNum(totals.leads)],
                    ["Цена лида", fmtKzt(totals.cpl)],
                    ["Квал. лиды", fmtNum(totals.qualified_leads)],
                  ].map(([label, val]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{val}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <div className="mteam-card mads-empty">
                  Цифры появятся, когда подключится сервис аналитики.
                </div>
              )}

              {(data.dashboard?.funnel_stages || []).length > 0 && (
                <section className="mana-section">
                  <h2>Воронка и цена каждого этапа</h2>
                  <Funnel stages={data.dashboard!.funnel_stages} />
                </section>
              )}

              {data.dashboard && (
                <div className="mana-two">
                  <div className="mteam-card">
                    <h2>Лиды по регионам</h2>
                    {data.dashboard.by_region.length === 0 ? (
                      <p className="mteam-empty">Регионов пока нет</p>
                    ) : (
                      <ul className="mana-regions">
                        {data.dashboard.by_region.map((r) => (
                          <li key={r.region}>
                            <div>
                              <strong>{r.region}</strong>
                              <span>
                                {fmtNum(r.leads)} · {r.share_pct}%
                              </span>
                            </div>
                            <i style={{ width: `${(r.leads / maxRegionLeads) * 100}%` }} />
                            <small>
                              Цена лида {fmtKzt(r.cpl)} · Выручка {fmtKzt(r.revenue)}
                            </small>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="mteam-card">
                    {data.dashboard.by_account.length === 0 ? (
                      <p className="mteam-empty mana-empty">Рекламных кабинетов пока нет</p>
                    ) : (
                      <div
                        className="mteam-table mana-accounts"
                        tabIndex={0}
                        role="region"
                        aria-label="Рекламные кабинеты"
                      >
                        <table>
                          <thead>
                            <tr>
                              <th>Рекламные кабинеты</th>
                              <th>Расход</th>
                              <th>Лиды</th>
                              <th>Продажи</th>
                              <th>Выручка</th>
                              <th>ROMI</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.dashboard.by_account.map((a) => {
                              const fullActId = a.meta_ad_account_id
                                ? `act_${a.meta_ad_account_id.replace(/^act_/, "").trim()}`
                                : "";
                              return (
                                <tr key={a.project_id}>
                                  <th scope="row">
                                    {a.name}
                                    <small title={fullActId || undefined}>
                                      {a.meta_ad_account_id ? `${shortAdAccountId(a.meta_ad_account_id)} · ` : ""}
                                      {CRM_LABELS[a.crm_type] || a.crm_type}
                                    </small>
                                  </th>
                                  <td>{fmtKzt(a.spend)}</td>
                                  <td>{fmtNum(a.leads)}</td>
                                  <td>{fmtNum(a.purchases)}</td>
                                  <td>{fmtKzt(a.revenue)}</td>
                                  <td>{fmtPct(a.romi_pct)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {data && tab === "creatives" && (
            <div className="maudit-tab mana-body" aria-busy={loading}>
              <div className="mteam-card maudit-stack">
                <div className="maudit-row maudit-row--between">
                  <h2>По дням</h2>
                  <div className="mcat-tabs" role="group" aria-label="Что показать на графике">
                    {CHART_METRICS.map(([m, lbl]) => (
                      <button
                        key={m}
                        type="button"
                        className="mcat-tab"
                        aria-pressed={chartMetric === m}
                        onClick={() => setChartMetric(m)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
                <DailyChart points={data.creatives?.daily || []} metric={chartMetric} />
              </div>

              {(data.creatives?.items || []).length === 0 ? (
                <div className="mteam-card mads-empty">За выбранный период объявлений нет.</div>
              ) : (
                <div className="mads-table mana-ads" tabIndex={0} role="region" aria-label="Объявления">
                  <table>
                    <thead>
                      <tr>
                        <th>Объявление</th>
                        <th className="is-num">Расход</th>
                        <th className="is-num">Лиды</th>
                        <th className="is-num">Цена лида</th>
                        <th className="is-num">Квал. лиды</th>
                        <th className="is-num">Цена квал.</th>
                        <th className="is-num">Продажи</th>
                        <th className="is-num">Выручка</th>
                        <th className="is-num">ROI</th>
                        <th className="is-num">ROMI</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.creatives!.items.map((c) => (
                        <tr key={`${c.project_id}-${c.ad_id}`}>
                          <td>
                            <button type="button" className="mana-ad" onClick={() => setActiveCreative(c)}>
                              {safeImageUrl(c.preview_url) ? (
                                <img src={safeImageUrl(c.preview_url)!} alt="" referrerPolicy="no-referrer" />
                              ) : (
                                <i>Нет фото</i>
                              )}
                              <span>
                                <strong>{c.ad_name}</strong>
                                <small>{c.offer || c.ad_id}</small>
                              </span>
                            </button>
                          </td>
                          <td className="is-num">{fmtKzt(c.spend)}</td>
                          <td className="is-num">{fmtNum(c.leads)}</td>
                          <td className="is-num">{fmtKzt(c.cpl)}</td>
                          <td className="is-num">{fmtNum(c.qualified_leads)}</td>
                          <td className="is-num">{fmtKzt(c.cost_per_qualified)}</td>
                          <td className="is-num">{fmtNum(c.purchases)}</td>
                          <td className="is-num">
                            <strong>{fmtKzt(c.revenue)}</strong>
                          </td>
                          <td className="is-num">{fmtPct(c.roi_pct)}</td>
                          <td className="is-num">{fmtPct(c.romi_pct)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {data && tab === "leads" && (
            <div className="maudit-tab">
              <div className="mana-filters">
                <input
                  type="search"
                  className="mcat-input mana-search"
                  value={leadSearch}
                  onChange={(e) => setLeadSearch(e.target.value)}
                  placeholder="Имя, телефон, объявление или регион"
                  aria-label="Поиск заявок"
                />
                <StyledDropdown
                  value={leadStageFilter}
                  onChange={setLeadStageFilter}
                  className="mads-select"
                  options={[{ value: "", label: "Все этапы" }, ...STAGE_OPTIONS]}
                />
                <StyledDropdown
                  value={leadCapiFilter}
                  onChange={setLeadCapiFilter}
                  className="mads-select"
                  options={[
                    { value: "", label: "Любой статус Meta" },
                    { value: "ok", label: "Принято Meta" },
                    { value: "test", label: "Тестовые" },
                    { value: "error", label: "Ошибка или старше 7 дней" },
                    { value: "not_sent", label: "Не отправлено" },
                  ]}
                />
                {canEdit && (
                  <button
                    type="button"
                    onClick={openCreateModal}
                    disabled={!data.reachable || !(data.projects || []).length}
                    className="mcat-btn mcat-btn--primary"
                  >
                    <Plus size={16} aria-hidden="true" />
                    Добавить заявку
                  </button>
                )}
              </div>

              {leadsItemsCount === 0 ? (
                <div className="mteam-card mads-empty">
                  {leadStageFilter || leadCapiFilter || debouncedSearch
                    ? "По этим фильтрам заявок нет."
                    : "За выбранный период заявок нет."}
                </div>
              ) : (
                <div
                  className="mads-table mana-leads mana-body"
                  aria-busy={loading}
                  tabIndex={0}
                  role="region"
                  aria-label="Заявки"
                >
                  <table>
                    <thead>
                      <tr>
                        <th>Клиент</th>
                        <th>Объявление</th>
                        <th>Этап</th>
                        <th>Сумма, ₸</th>
                        <th>Meta</th>
                        {canEdit && (
                          <th>
                            <span className="sr-only">Сохранить</span>
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {data.leads!.items.map((lead) => {
                        const badge = CAPI_STATUS_BADGE[lead.capi_status] || CAPI_STATUS_BADGE.not_sent;
                        const name = lead.lead_name || "Без имени";
                        const saved = lead.value > 0 ? String(lead.value) : "";
                        const stage = draftStages[lead.id] ?? lead.stage;
                        const value = draftValues[lead.id] ?? saved;
                        const changed = stage !== lead.stage || value !== saved;
                        return (
                          <tr key={lead.id}>
                            <td>
                              <strong>{name}</strong>
                              <small>
                                {[lead.phone, lead.region].filter(Boolean).join(" · ") || "Без телефона"}
                              </small>
                              <small>{fmtTime(lead.created_at)}</small>
                            </td>
                            <td>
                              {lead.ad_name || lead.ad_id || "—"}
                              <small>
                                {SOURCE_LABELS[lead.source] || lead.source}
                                {lead.crm_mode === "crm" ? " · из CRM" : ""}
                              </small>
                            </td>
                            <td>
                              {canEdit ? (
                                <select
                                  className="mcat-input"
                                  aria-label={`Этап: ${name}`}
                                  value={stage}
                                  onChange={(e) =>
                                    setDraftStages((prev) => ({ ...prev, [lead.id]: e.target.value }))
                                  }
                                >
                                  {STAGE_OPTIONS.map((o) => (
                                    <option key={o.value} value={o.value}>
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                STAGE_OPTIONS.find((o) => o.value === lead.stage)?.label || lead.stage_label
                              )}
                            </td>
                            <td>
                              {canEdit ? (
                                <input
                                  type="number"
                                  min={0}
                                  className="mcat-input"
                                  aria-label={`Сумма: ${name}`}
                                  placeholder="0"
                                  value={value}
                                  onChange={(e) =>
                                    setDraftValues((prev) => ({ ...prev, [lead.id]: e.target.value }))
                                  }
                                />
                              ) : (
                                fmtKzt(lead.value)
                              )}
                            </td>
                            <td>
                              <span className={`mteam-tag ${badge.cls}`}>{badge.label}</span>
                              {lead.capi_error && <small className="is-bad">{lead.capi_error}</small>}
                            </td>
                            {canEdit && (
                              <td>
                                <button
                                  type="button"
                                  disabled={savingLeadId === lead.id}
                                  onClick={() => void applyLeadStage(lead)}
                                  className={`mcat-btn mcat-btn--sm ${changed ? "mcat-btn--primary" : "mcat-btn--quiet"}`}
                                >
                                  {savingLeadId === lead.id ? "Сохраняем…" : "Сохранить"}
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {leadsTotal > 0 && (
                <div className="maudit-row maudit-row--between">
                  <span className="maudit-hint">
                    {leadsShownFrom}–{leadsShownTo} из {leadsTotal}
                  </span>
                  {(leadsHasPrev || leadsHasNext) && (
                    <div className="mteam-actions">
                      <button
                        type="button"
                        disabled={!leadsHasPrev || loading}
                        onClick={() => setLeadsOffset(Math.max(0, leadsOffset - LEADS_PAGE_SIZE))}
                        className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                      >
                        Назад
                      </button>
                      <button
                        type="button"
                        disabled={!leadsHasNext || loading}
                        onClick={() => setLeadsOffset(leadsOffset + LEADS_PAGE_SIZE)}
                        className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                      >
                        Вперёд
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {data && tab === "capi" && (
            <div className="maudit-tab mana-body" aria-busy={loading}>
              <div className="mteam-card maudit-stack">
                <div className="mteam-head">
                  <div>
                    <h2>События для Meta</h2>
                    <p className="mteam-sub">Meta видит квал. лиды и продажи и лучше подбирает людей</p>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      disabled={syncBusy || !data.reachable}
                      onClick={() => void runCapiSync()}
                      className="mcat-btn mcat-btn--primary"
                    >
                      <Send size={15} aria-hidden="true" />
                      {syncBusy ? "Отправляем…" : "Отправить новые"}
                    </button>
                  )}
                </div>
                <dl className="mteam-stats mana-stats">
                  {(
                    [
                      ["Квал. лиды", data.capi?.summary?.qualified_sent],
                      ["Продажи", data.capi?.summary?.purchases_sent],
                      ["Принято Meta", data.capi?.summary?.sent_count ?? data.capi?.summary?.success_count],
                      [
                        "Тестовые",
                        (data.capi?.summary?.mock_count ?? 0) + (data.capi?.summary?.dry_run_count ?? 0),
                      ],
                      ["Ошибки", data.capi?.summary?.error_count],
                    ] as Array<[string, number | undefined]>
                  ).map(([label, val]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd className={label === "Ошибки" && val ? "is-bad" : ""}>
                        {data.capi ? fmtNum(val ?? 0) : "—"}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>

              {(data.capi?.error_reasons || []).length > 0 && (
                <div className="mteam-card">
                  <h2>Почему не отправилось</h2>
                  <ul className="mana-reasons">
                    {data.capi!.error_reasons.map((er) => (
                      <li key={er.reason}>
                        <span>{er.reason}</span>
                        <span className="mteam-tag mteam-tag--bad">{er.count}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mana-filters">
                <StyledDropdown
                  value={capiLogFilter}
                  onChange={setCapiLogFilter}
                  className="mads-select"
                  options={[
                    { value: "", label: "Все события" },
                    { value: "ok", label: "Принятые" },
                    { value: "error", label: "С ошибкой" },
                    { value: "test", label: "Тестовые" },
                  ]}
                />
              </div>

              {(data.capi?.deliveries || []).length === 0 ? (
                <div className="mteam-card mads-empty">Событий за выбранный период нет.</div>
              ) : (
                <div className="mads-table mana-log" tabIndex={0} role="region" aria-label="Журнал событий">
                  <table>
                    <thead>
                      <tr>
                        <th>Когда</th>
                        <th>Событие</th>
                        <th className="is-num">Сумма</th>
                        <th>Статус</th>
                        <th className="is-num">Попыток</th>
                        <th>Причина ошибки</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.capi!.deliveries.map((d) => {
                        const badge = CAPI_STATUS_BADGE[d.status] || CAPI_STATUS_BADGE.not_sent;
                        return (
                          <tr key={`${d.project_id}-${d.event_id}`}>
                            <td className="whitespace-nowrap">{fmtTime(d.updated_at)}</td>
                            <td>
                              <strong>{EVENT_LABELS[d.event_name] || d.event_name}</strong>
                              <small title="Номер события: по нему Meta убирает повторы">{d.event_id}</small>
                            </td>
                            <td className="is-num">{d.value > 0 ? fmtKzt(d.value) : "—"}</td>
                            <td>
                              <span className={`mteam-tag ${badge.cls}`}>{badge.label}</span>
                            </td>
                            <td className="is-num">{d.attempts}</td>
                            <td className={d.last_error ? "is-bad" : ""}>{d.last_error || "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {createOpen && (
        <div
          className="mteam-scrim"
          role="presentation"
          onMouseDown={(e) => e.target === e.currentTarget && !createBusy && closeCreate()}
        >
          <form
            ref={createRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mana-create-title"
            onSubmit={(e) => void submitNewLead(e)}
            className="mteam-dialog mana-dialog"
          >
            <div className="mana-dialog__top">
              <div>
                <h2 id="mana-create-title">Новая заявка</h2>
                <p className="mteam-sub">
                  На этапах «Квалифицированный лид» и «Продажа» событие сразу уйдёт в Meta
                </p>
              </div>
              <button
                type="button"
                className="mana-x"
                disabled={createBusy}
                onClick={closeCreate}
                aria-label="Закрыть"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            {createError && <AdsNote tone="error">{createError}</AdsNote>}

            <div className="mana-fields">
              <div className="is-full">
                <span className="mcat-label">Проект</span>
                <StyledDropdown
                  value={newLead.project_id}
                  onChange={(val) => setNewLead((prev) => ({ ...prev, project_id: val }))}
                  className="mads-select"
                  options={(data?.projects || []).map((p) => ({ value: p.project_id, label: p.name }))}
                />
              </div>
              <label>
                <span className="mcat-label">Имя клиента</span>
                <input
                  type="text"
                  maxLength={200}
                  data-autofocus
                  className="mcat-input"
                  value={newLead.name}
                  onChange={(e) => setNewLead((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="Айжан Серикова"
                />
              </label>
              <label>
                <span className="mcat-label">Телефон</span>
                <input
                  type="tel"
                  maxLength={40}
                  className="mcat-input"
                  value={newLead.phone}
                  onChange={(e) => setNewLead((prev) => ({ ...prev, phone: e.target.value }))}
                  placeholder="+7 700 123 45 67"
                />
              </label>
              <div>
                <span className="mcat-label">Этап</span>
                <StyledDropdown
                  value={newLead.stage}
                  onChange={(val) => setNewLead((prev) => ({ ...prev, stage: val }))}
                  className="mads-select"
                  options={STAGE_OPTIONS}
                />
              </div>
              <label>
                <span className="mcat-label">Сумма, ₸</span>
                <input
                  type="number"
                  min={0}
                  className="mcat-input"
                  value={newLead.value}
                  onChange={(e) => setNewLead((prev) => ({ ...prev, value: e.target.value }))}
                  placeholder="0"
                />
              </label>
              <div>
                <span className="mcat-label">Источник</span>
                <StyledDropdown
                  value={newLead.source}
                  onChange={(val) => setNewLead((prev) => ({ ...prev, source: val }))}
                  className="mads-select"
                  options={SOURCE_OPTIONS}
                />
              </div>
              <label>
                <span className="mcat-label">Регион</span>
                <input
                  type="text"
                  maxLength={120}
                  className="mcat-input"
                  value={newLead.region}
                  onChange={(e) => setNewLead((prev) => ({ ...prev, region: e.target.value }))}
                  placeholder="Алматы"
                />
              </label>
              <label>
                <span className="mcat-label">ID объявления</span>
                <input
                  type="text"
                  maxLength={100}
                  className="mcat-input"
                  value={newLead.ad_id}
                  onChange={(e) => setNewLead((prev) => ({ ...prev, ad_id: e.target.value }))}
                  placeholder="23851234567"
                />
              </label>
              <label>
                <span className="mcat-label">Название объявления</span>
                <input
                  type="text"
                  maxLength={200}
                  className="mcat-input"
                  value={newLead.ad_name}
                  onChange={(e) => setNewLead((prev) => ({ ...prev, ad_name: e.target.value }))}
                  placeholder="Оффер весна"
                />
              </label>
            </div>

            <div className="mteam-dialog__foot">
              <button
                type="button"
                disabled={createBusy}
                onClick={closeCreate}
                className="mcat-btn mcat-btn--quiet"
              >
                Отмена
              </button>
              <button type="submit" disabled={createBusy} className="mcat-btn mcat-btn--primary">
                {createBusy ? "Сохраняем…" : "Добавить"}
              </button>
            </div>
          </form>
        </div>
      )}

      {activeCreative && (
        <div
          className="mteam-scrim"
          role="presentation"
          onMouseDown={(e) => e.target === e.currentTarget && closeCreative()}
        >
          <div
            ref={creativeRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mana-ad-title"
            className="mteam-dialog mana-dialog"
          >
            <div className="mana-dialog__top">
              <div>
                <h2 id="mana-ad-title">{activeCreative.ad_name}</h2>
                <p className="mteam-sub">
                  {[activeCreative.campaign_name, activeCreative.ad_id].filter(Boolean).join(" · ")}
                </p>
              </div>
              <button type="button" className="mana-x" onClick={closeCreative} aria-label="Закрыть">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {safeImageUrl(activeCreative.preview_url) && (
              <img
                src={safeImageUrl(activeCreative.preview_url)!}
                alt={activeCreative.ad_name}
                referrerPolicy="no-referrer"
                className="mana-preview"
              />
            )}
            <dl className="mana-about">
              {[
                ["Оффер", activeCreative.offer],
                ["Аудитория", activeCreative.audience],
                ["Текст", activeCreative.copy_text],
              ]
                .filter(([, text]) => text)
                .map(([label, text]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{text}</dd>
                  </div>
                ))}
            </dl>
            <h3>Воронка объявления</h3>
            <Funnel stages={activeCreative.funnel} />
          </div>
        </div>
      )}
    </>
  );
}
