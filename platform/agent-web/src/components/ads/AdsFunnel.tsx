import { formatAmount, formatPercent } from "@/lib/ads-format";
import { funnelHeight, type AdsMetrics } from "@/lib/ads-report";

/** Воронка от показа до продажи. Под числом доля от предыдущего этапа. */
export default function AdsFunnel({ totals }: { totals: AdsMetrics }) {
  const stages: Array<[string, number, number | null]> = [
    ["Показы", totals.impressions, null],
    ["Клики", totals.clicks, totals.ctr],
    ["Лиды", totals.leads, totals.lead_rate],
    ["Квал.", totals.qualified, totals.qualified_rate],
    ["Продажи", totals.purchases, totals.purchase_rate],
  ];
  const max = Math.max(...stages.map(([, value]) => value));

  return (
    <div className="mads-card mads-funnel">
      <h2>Воронка</h2>
      <ol title="Высота столбцов в логарифмической шкале">
        {stages.map(([label, value, rate]) => (
          <li key={label}>
            <strong>{formatAmount(value)}</strong>
            <small>{rate === null ? "\u00a0" : formatPercent(rate)}</small>
            <span className="mads-funnel__bar" aria-hidden="true">
              <i style={{ height: `${funnelHeight(value, max)}%` }} />
            </span>
            <span>{label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
