import { useBrand } from "@/components/BrandProvider";
import { formatKzt, formatPct, type AuditedMetaAdRow, type MetaAdsAuditReport } from "@/lib/meta-ads-audit";

export type AiEnhancement = {
  executiveSummary: string;
  creativeHypotheses: string[];
  salesHook: string;
};

/** Белый лист отчёта: его видит и печатает в PDF клиент. */
export default function AuditPaper({
  report,
  ai,
  hidden,
}: {
  report: MetaAdsAuditReport;
  ai: AiEnhancement | null;
  hidden: boolean;
}) {
  const brand = useBrand();
  const isClient = brand.key === "client";
  const offer = report.recommendedOffer;
  return (
    <article className="mpaper" data-hidden={hidden} aria-label="Отчёт для клиента">
      <header className="mpaper-head">
        <div>
          <p className="mpaper-brand">
            <b>{isClient ? brand.name : ".maydi"}</b> Экспресс-аудит Meta Ads
          </p>
          <h2>{report.clientName}</h2>
          <p>
            {report.niche}. {report.periodLabel}.
          </p>
          <p>
            Целевая цена лида (CPL): <b>{formatKzt(report.targetCplKzt)}</b>. Объявлений: {report.adsCount}.
            {report.currency === "USD" && ` Курс доллара: ${report.usdToKztRate} ₸.`}
          </p>
        </div>
        <div className="mpaper-grade" data-grade={report.grade}>
          <span>Здоровье кабинета</span>
          <strong>
            {report.healthScore}
            <small> из 100</small>
          </strong>
          <span>
            Оценка {report.grade}. {report.gradeLabel}
          </span>
        </div>
      </header>

      <dl className="mpaper-kpi">
        <Kpi
          label="Потрачено"
          value={formatKzt(report.totalSpendKzt)}
          note={`CTR ${formatPct(report.avgCtrPct)}`}
        />
        <Kpi
          label="Лиды"
          value={String(report.totalLeads)}
          note={`в среднем ${formatKzt(report.avgCplKzt)}`}
        />
        <Kpi
          tone="bad"
          label="Потрачено впустую"
          value={formatKzt(report.wastedSpendKzt)}
          note={`${formatPct(report.wastedSharePct)} расхода`}
        />
        <Kpi
          tone="good"
          label="Можно получить ещё"
          value={`+${report.potentialExtraLeads} лидов`}
          note="за тот же бюджет"
        />
      </dl>

      {ai && (
        <section className="mpaper-ai">
          <h3>Главное и новые идеи</h3>
          <p>{ai.executiveSummary}</p>
          {ai.creativeHypotheses.length > 0 && (
            <ul>
              {ai.creativeHypotheses.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          )}
          {ai.salesHook && (
            <p>
              <b>{ai.salesHook}</b>
            </p>
          )}
        </section>
      )}

      <section>
        <h3>Выключить сегодня</h3>
        {report.killList.length === 0 ? (
          <p>Объявлений, которые сливают бюджет, не найдено.</p>
        ) : (
          <AdTable rows={report.killList} kind="kill" />
        )}
      </section>

      <section>
        <h3>Усилить бюджетом</h3>
        {report.scaleList.length === 0 ? (
          <p>Объявлений с ценой лида ниже целевой пока нет. Нужны новые креативы.</p>
        ) : (
          <AdTable rows={report.scaleList} kind="scale" />
        )}
      </section>

      {report.findings.length > 0 && (
        <section>
          <h3>Ключевые находки</h3>
          <ul className="mpaper-grid">
            {report.findings.map((f) => (
              <li key={f.title} data-tone={f.severity}>
                <b>{f.title}</b>
                <p>{f.detail}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>План на 7 дней</h3>
        <ol className="mpaper-grid">
          {report.actionPlan7Days.map((step) => (
            <li key={step.dayLabel}>
              <span>{step.dayLabel}</span>
              <b>{step.title}</b>
              <p>{step.detail}</p>
            </li>
          ))}
        </ol>
      </section>

      {!isClient && (
        <section className="mpaper-offer">
          <span>Следующий шаг</span>
          <div>
            <h3>{offer.title}</h3>
            <strong>{offer.priceRange}</strong>
          </div>
          <p>{offer.rationale}</p>
          <ul>
            {offer.bullets.map((bullet) => (
              <li key={bullet}>{bullet}</li>
            ))}
          </ul>
          <p>
            <b>{offer.cta}</b>
          </p>
        </section>
      )}

      <footer>
        <span>{isClient ? brand.name : "maydi, система продаж с рекламы"}</span>
        <span>
          {report.managerName ? `Аудит подготовил: ${report.managerName}` : "Экспресс-разбор, 20 минут"}
        </span>
      </footer>
    </article>
  );
}

function Kpi({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string;
  note: string;
  tone?: "bad" | "good";
}) {
  return (
    <div data-tone={tone}>
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong> <span>{note}</span>
      </dd>
    </div>
  );
}

function AdTable({ rows, kind }: { rows: AuditedMetaAdRow[]; kind: "kill" | "scale" }) {
  const kill = kind === "kill";
  return (
    <div className="mpaper-table" tabIndex={0} role="region" aria-label={kill ? "Выключить" : "Усилить"}>
      <table>
        <thead>
          <tr>
            <th scope="col">Объявление</th>
            <th scope="col">Расход</th>
            <th scope="col">Лиды</th>
            <th scope="col">Цена лида</th>
            <th scope="col">{kill ? "Впустую" : "CTR"}</th>
            {kill && <th scope="col">Причина</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                {row.adName}
                <small>{row.campaignName}</small>
              </th>
              <td>{formatKzt(row.spendKzt)}</td>
              <td>{row.leads}</td>
              <td className={kill ? undefined : "is-good"}>{formatKzt(row.cplKzt)}</td>
              <td className={kill ? "is-bad" : undefined}>
                {kill ? formatKzt(row.wastedSpendKzt) : formatPct(row.ctrPct)}
              </td>
              {kill && <td>{row.reasons.join(". ")}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
