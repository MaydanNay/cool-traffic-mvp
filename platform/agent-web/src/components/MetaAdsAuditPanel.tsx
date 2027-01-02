"use client";

import { useMemo, useState } from "react";
import { Check, Copy, FileText, LoaderCircle, Printer, Sparkles } from "lucide-react";
import { useBrand } from "@/components/BrandProvider";
import AdsNote from "@/components/ads/AdsNote";
import AuditPaper, { type AiEnhancement } from "@/components/ads/AuditPaper";
import { NumberInput } from "@/components/agent/AgentControls";
import { useCopy } from "@/components/agent/AgentDialog";
import StyledDropdown from "@/components/StyledDropdown";
import { adminRequest, errorText } from "@/lib/admin-request";
import {
  formatKzt,
  mapCoolTrafficCreativesToRows,
  META_AUDIT_PRESETS,
  type MetaAdRow,
  type MetaAdsCurrency,
  parseMetaAdsCsv,
  runMetaAdsAudit,
} from "@/lib/meta-ads-audit";

type Project = { project_id: string; name: string };
type Note = { tone: "ok" | "error"; text: string };

const MAX_CSV_BYTES = 2 * 1024 * 1024;
const PERIOD_DAYS = 30;
const DEFAULT_CPL = 2500;
const DEFAULT_RATE = 500;
const NO_PERIOD = "Период не указан";

const isoDay = (d: Date) =>
  [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const ruDay = (d: Date) => isoDay(d).split("-").reverse().join(".");

export default function MetaAdsAuditPanel({ workspaceId }: { workspaceId: string }) {
  const brand = useBrand();
  const [first] = META_AUDIT_PRESETS;
  /** Название источника; пример не перепутать с данными клиента */
  const [source, setSource] = useState<{ label: string; presetId: string | null }>({
    label: first.label,
    presetId: first.id,
  });
  const [clientName, setClientName] = useState(first.clientName);
  const [niche, setNiche] = useState(first.niche);
  const [periodLabel, setPeriodLabel] = useState(first.periodLabel);
  const [cpl, setCpl] = useState(first.targetCplKzt);
  const [currency, setCurrency] = useState<MetaAdsCurrency>(first.currency);
  const [rate, setRate] = useState(DEFAULT_RATE);
  /** Что подставили сами: чужие данные это сменят, а введённое вручную останется */
  const [auto, setAuto] = useState({
    clientName: first.clientName,
    niche: first.niche,
    periodLabel: first.periodLabel,
  });
  const [managerName, setManagerName] = useState("");
  const [rows, setRows] = useState<MetaAdRow[]>(first.rows);

  const [csvText, setCsvText] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState("");
  const [importing, setImporting] = useState(false);
  const [note, setNote] = useState<Note | null>(null);

  const [view, setView] = useState<"pdf" | "text">("pdf");
  const { copied, failed, copy } = useCopy();
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  /** Для каких цифр AI писал выводы: к другим цифрам они не подходят */
  const [ai, setAi] = useState<{ key: string; data: AiEnhancement } | null>(null);

  const cplOk = cpl >= 100;
  const rateOk = rate >= 1;
  const targetCplKzt = cplOk ? cpl : DEFAULT_CPL;
  const usdToKztRate = rateOk ? rate : DEFAULT_RATE;

  const report = useMemo(
    () =>
      runMetaAdsAudit({
        clientName,
        niche,
        periodLabel: periodLabel.trim() || NO_PERIOD,
        targetCplKzt,
        currency,
        usdToKztRate,
        managerName,
        clientBrand: brand.key === "client" ? brand.name : undefined,
        rows,
      }),
    [clientName, niche, periodLabel, targetCplKzt, currency, usdToKztRate, managerName, brand, rows]
  );
  const aiInput = useMemo(
    () => ({
      clientName: report.clientName,
      niche: report.niche,
      periodLabel: report.periodLabel,
      targetCplKzt: report.targetCplKzt,
      totalSpendKzt: report.totalSpendKzt,
      totalLeads: report.totalLeads,
      avgCplKzt: report.avgCplKzt,
      wastedSpendKzt: report.wastedSpendKzt,
      wastedSharePct: report.wastedSharePct,
      healthScore: report.healthScore,
      grade: report.grade,
      killList: report.killList.map((r) => ({
        adName: r.adName,
        spendKzt: r.spendKzt,
        leads: r.leads,
        cplKzt: r.cplKzt,
        reason: r.reasons[0] || "",
      })),
      scaleList: report.scaleList.map((r) => ({
        adName: r.adName,
        spendKzt: r.spendKzt,
        leads: r.leads,
        cplKzt: r.cplKzt,
      })),
    }),
    [report]
  );
  const aiKey = useMemo(() => JSON.stringify(aiInput), [aiInput]);
  const aiFresh = ai?.key === aiKey;

  function applyPreset(id: string) {
    const preset = META_AUDIT_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setSource({ label: preset.label, presetId: preset.id });
    setClientName(preset.clientName);
    setNiche(preset.niche);
    setPeriodLabel(preset.periodLabel);
    setAuto({ clientName: preset.clientName, niche: preset.niche, periodLabel: preset.periodLabel });
    setCpl(preset.targetCplKzt);
    setCurrency(preset.currency);
    setRows(preset.rows);
    setWarnings([]);
    setNote(null);
  }

  /** Настоящие данные: подставленное из примера или прошлого кабинета не должно уйти клиенту в отчёте. */
  function applyReal(label: string, next: MetaAdRow[], money: MetaAdsCurrency, name = "", period = "") {
    const fill = (now: string, auto: string, value: string) => value || (now === auto ? "" : now);
    setClientName(fill(clientName, auto.clientName, name));
    setNiche(fill(niche, auto.niche, ""));
    setPeriodLabel(fill(periodLabel, auto.periodLabel, period));
    setAuto({ clientName: name, niche: "", periodLabel: period });
    setSource({ label, presetId: null });
    setRows(next);
    setCurrency(money);
    setNote({
      tone: "ok",
      text: `Загружено объявлений: ${next.length}. Проверьте компанию, нишу, период и цену лида ниже.`,
    });
  }

  function applyCsv(raw: string, label: string) {
    const parsed = parseMetaAdsCsv(raw);
    setWarnings(parsed.warnings);
    if (parsed.rows.length === 0) {
      setNote({ tone: "error", text: "В CSV нет объявлений. В отчёте остались прежние данные." });
      return;
    }
    applyReal(label, parsed.rows, parsed.detectedCurrency);
  }

  async function pickFile(file: File) {
    setWarnings([]);
    if (!/\.(csv|tsv|txt)$/i.test(file.name)) {
      setNote({ tone: "error", text: "Нужен файл CSV. В Ads Manager выберите экспорт в CSV, а не в Excel." });
      return;
    }
    if (file.size > MAX_CSV_BYTES) {
      setNote({ tone: "error", text: "Файл больше 2 МБ. Выгрузите меньший период." });
      return;
    }
    try {
      applyCsv(await file.text(), file.name);
    } catch {
      setNote({ tone: "error", text: "Не удалось прочитать файл. Вставьте таблицу текстом." });
    }
  }

  async function importCabinet(nextProject: string) {
    setImporting(true);
    setNote(null);
    setWarnings([]);
    const to = new Date();
    const from = new Date(to);
    from.setDate(to.getDate() - PERIOD_DAYS + 1);
    try {
      const params = new URLSearchParams({ workspaceId, date_from: isoDay(from), date_to: isoDay(to) });
      if (nextProject) params.set("project_id", nextProject);
      const data = await adminRequest<{
        reachable?: boolean;
        apiError?: string | null;
        projects?: Project[];
        creatives?: { items?: unknown[] } | null;
      }>(`/api/analytics/overview?${params}`);
      const list = data.projects ?? [];
      if (list.length > 0) setProjects(list);
      if (!data.reachable || data.apiError || !data.creatives) {
        throw new Error("Аналитика сейчас недоступна. Загрузите CSV.");
      }
      const mapped = mapCoolTrafficCreativesToRows(data.creatives.items ?? []);
      if (mapped.length === 0) {
        throw new Error("За 30 дней в кабинете нет объявлений с расходом. В отчёте остались прежние данные.");
      }
      const name = list.find((p) => p.project_id === nextProject)?.name;
      setProjectId(nextProject);
      applyReal(name ?? "Подключённый кабинет", mapped, "KZT", name, `${ruDay(from)}–${ruDay(to)}`);
    } catch (e) {
      setNote({ tone: "error", text: errorText(e) });
    } finally {
      setImporting(false);
    }
  }

  async function enhance() {
    setAiBusy(true);
    setAiError(null);
    try {
      const data = await adminRequest<{ ok?: boolean; reason?: string; enhancement?: AiEnhancement }>(
        "/api/ads/audit-ai",
        { method: "POST", json: { workspaceId, ...aiInput } }
      );
      if (!data.ok || !data.enhancement) throw new Error(data.reason || "AI не ответил. Попробуйте ещё раз.");
      setAi({ key: aiKey, data: data.enhancement });
    } catch (e) {
      setAiError(errorText(e));
    } finally {
      setAiBusy(false);
    }
  }

  return (
    <div className="mtool maudit mteam">
      <div className="mtool-side print:hidden">
        {/* Пока идёт загрузка, её ответ не должен затереть более новые данные */}
        <fieldset disabled={importing} className="mtool-fields">
          <section className="mteam-card maudit-stack">
            <div>
              <h2>Данные</h2>
              <p className="mteam-sub">
                {source.presetId ? "Пример: " : "Источник: "}
                {source.label}
              </p>
            </div>
            {note && <AdsNote tone={note.tone}>{note.text}</AdsNote>}
            {warnings.length > 0 && (
              <ul className="maudit-points mtool-warn">
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <label className="maudit-file">
              <FileText size={18} aria-hidden="true" />
              <span>Загрузить CSV из Ads Manager</span>
              <input
                type="file"
                accept=".csv,.tsv,.txt,text/csv"
                aria-label="CSV из Ads Manager"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void pickFile(file);
                }}
              />
            </label>
            <details>
              <summary className="maudit-link">Вставить таблицу текстом</summary>
              <div className="maudit-stack mt-2">
                <textarea
                  rows={5}
                  value={csvText}
                  aria-label="Таблица CSV"
                  placeholder="Название кампании;Название объявления;Потраченная сумма;Показы;Клики;Результаты"
                  onChange={(e) => setCsvText(e.target.value)}
                  className="mcat-input"
                />
                <button
                  type="button"
                  className="mcat-btn mcat-btn--quiet"
                  disabled={!csvText.trim()}
                  onClick={() => applyCsv(csvText, "вставленная таблица")}
                >
                  Рассчитать
                </button>
              </div>
            </details>
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet"
              disabled={importing}
              onClick={() => void importCabinet(projectId)}
            >
              {importing && <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />}
              {importing ? "Загружаем…" : "Взять из кабинета за 30 дней"}
            </button>
            {projects.length > 1 && (
              <div>
                <span className="mcat-label">Проект</span>
                <StyledDropdown
                  className="mads-select"
                  disabled={importing}
                  value={projectId}
                  onChange={(id) => void importCabinet(id)}
                  options={[
                    { value: "", label: "Все проекты" },
                    ...projects.map((p) => ({ value: p.project_id, label: p.name })),
                  ]}
                />
              </div>
            )}
            <div>
              <span className="mcat-label">Показать на примере</span>
              <div className="mtool-chips">
                {META_AUDIT_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="mcat-btn mcat-btn--quiet mcat-btn--sm"
                    aria-pressed={source.presetId === p.id}
                    onClick={() => applyPreset(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="mteam-card maudit-stack">
            <h2>Для отчёта</h2>
            <TextField
              id="au-client"
              label="Компания"
              value={clientName}
              onChange={setClientName}
              empty="Клиент"
            />
            <TextField
              id="au-niche"
              label="Ниша"
              value={niche}
              onChange={setNiche}
              empty="Услуги / малый бизнес"
            />
            <TextField
              id="au-period"
              label="Период"
              value={periodLabel}
              onChange={setPeriodLabel}
              empty={NO_PERIOD}
            />
            <div>
              <label className="mcat-label" htmlFor="au-cpl">
                Целевая цена лида (CPL), ₸
              </label>
              <NumberInput id="au-cpl" min={100} step={100} value={cpl} onChange={setCpl} />
              {!cplOk && (
                <p className="maudit-hint is-warn mt-2">
                  Нужно от 100 ₸. Пока считаем с {formatKzt(DEFAULT_CPL)}.
                </p>
              )}
            </div>
            <div>
              <span className="mcat-label">Валюта в данных</span>
              <StyledDropdown
                className="mads-select"
                value={currency}
                onChange={(v) => setCurrency(v === "USD" ? "USD" : "KZT")}
                options={[
                  { value: "KZT", label: "Тенге" },
                  { value: "USD", label: "Доллары" },
                ]}
              />
            </div>
            {currency === "USD" && (
              <div>
                <label className="mcat-label" htmlFor="au-rate">
                  Курс доллара, ₸
                </label>
                <NumberInput id="au-rate" min={1} step="any" value={rate} onChange={setRate} />
                {!rateOk && (
                  <p className="maudit-hint is-warn mt-2">Укажите курс. Пока считаем по {DEFAULT_RATE} ₸.</p>
                )}
              </div>
            )}
            <TextField
              id="au-manager"
              label="Кто подготовил"
              value={managerName}
              onChange={setManagerName}
              empty="Имя внизу отчёта"
            />
          </section>
        </fieldset>

        <section className="mteam-card maudit-stack">
          <div>
            <h2>Выводы AI</h2>
            <p className="mteam-sub">Добавит в отчёт резюме и идеи новых креативов.</p>
          </div>
          {ai && !aiFresh && (
            <p className="maudit-hint is-warn">Данные изменились, прежние выводы в отчёт не попадут.</p>
          )}
          {aiError && <AdsNote tone="error">{aiError}</AdsNote>}
          <div className="maudit-row">
            <button
              type="button"
              className="mcat-btn mcat-btn--quiet"
              disabled={aiBusy || rows.length === 0}
              onClick={() => void enhance()}
            >
              {aiBusy ? (
                <LoaderCircle className="mads-spin" size={16} aria-hidden="true" />
              ) : (
                <Sparkles size={16} aria-hidden="true" />
              )}
              {aiBusy ? "Пишем…" : ai ? "Написать заново" : "Добавить выводы"}
            </button>
            {ai && !aiBusy && (
              <button type="button" className="maudit-link" onClick={() => setAi(null)}>
                Убрать
              </button>
            )}
          </div>
        </section>
      </div>

      <div className="mtool-main">
        <div className="mtool-bar print:hidden">
          <div className="mcat-tabs" role="group" aria-label="Вид отчёта">
            <button
              type="button"
              className="mcat-tab"
              aria-pressed={view === "pdf"}
              onClick={() => setView("pdf")}
            >
              Отчёт
            </button>
            <button
              type="button"
              className="mcat-tab"
              aria-pressed={view === "text"}
              onClick={() => setView("text")}
            >
              Текст для мессенджера
            </button>
          </div>
          {view === "pdf" ? (
            <button type="button" className="mcat-btn mcat-btn--primary" onClick={() => window.print()}>
              <Printer size={16} aria-hidden="true" /> Сохранить в PDF
            </button>
          ) : (
            <button
              type="button"
              className="mcat-btn mcat-btn--primary"
              onClick={() => void copy(report.messengerSummary)}
            >
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              <span aria-live="polite">{copied ? "Скопировано" : "Копировать"}</span>
            </button>
          )}
        </div>
        {source.presetId && (
          <p className="maudit-hint is-warn print:hidden">
            Это пример с выдуманными цифрами, а не данные клиента.
          </p>
        )}
        {view === "text" && (
          <div className="maudit-stack print:hidden">
            {failed && <AdsNote tone="error">Браузер не дал скопировать. Выделите текст вручную.</AdsNote>}
            <pre className="mteam-card mtool-text" tabIndex={0}>
              {report.messengerSummary}
            </pre>
          </div>
        )}
        {/* Лист всегда на странице, чтобы печать работала с любой вкладки */}
        <AuditPaper report={report} ai={ai && aiFresh ? ai.data : null} hidden={view === "text"} />
      </div>
    </div>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  empty,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Что попадёт в отчёт, если поле пустое */
  empty: string;
}) {
  return (
    <div>
      <label className="mcat-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        value={value}
        maxLength={120}
        placeholder={empty}
        onChange={(e) => onChange(e.target.value)}
        className="mcat-input"
      />
    </div>
  );
}
