import { formatAmount, formatTenge } from "@/lib/ads-format";
import type { AdsMetrics } from "@/lib/ads-report";

const PETALS = 9;
/** Полный веер: каждый лепесток это 0,5x, второй закрывает окупаемость. */
const STEP = 0.5;

const PETAL = "M -7 -62 L -11 -104 A 11 11 0 0 1 11 -104 L 7 -62 A 7 7 0 0 1 -7 -62 Z";

export default function AdsRoas({ totals }: { totals: AdsMetrics }) {
  const { roas } = totals;
  const filled = Math.min(PETALS, (roas ?? 0) / STEP);

  return (
    <div className="mads-card mads-roas">
      <h2>ROAS</h2>
      <div className="mads-roas__fan" title="Два лепестка закрашены: реклама окупилась">
        <svg viewBox="-122 -120 244 130" aria-hidden="true">
          <defs>
            <clipPath id="mads-petal">
              <path d={PETAL} />
            </clipPath>
          </defs>
          {Array.from({ length: PETALS }, (_, i) => {
            const part = Math.max(0, Math.min(1, filled - i));
            return (
              <g key={i} transform={`rotate(${-84 + (168 / (PETALS - 1)) * i})`} clipPath="url(#mads-petal)">
                <rect x="-12" y="-116" width="24" height="62" className="mads-roas__track" />
                <rect x="-12" y={-54 - 62 * part} width="24" height={62 * part} className="mads-roas__fill" />
              </g>
            );
          })}
        </svg>
        <strong>{roas === null ? "—" : `${formatAmount(roas)}x`}</strong>
      </div>
      <dl>
        <div>
          <dt>Расход</dt>
          <dd>{formatTenge(totals.spend)}</dd>
        </div>
        <div>
          <dt>Доход</dt>
          <dd>{formatTenge(totals.revenue)}</dd>
        </div>
        <div>
          <dt>Средний чек</dt>
          <dd>{formatTenge(totals.avg_check)}</dd>
        </div>
      </dl>
    </div>
  );
}
