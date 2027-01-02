import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import AdsNote from "@/components/ads/AdsNote";
import AdsStatus from "@/components/ads/AdsStatus";
import { formatAmount, formatStamp, jobLabel } from "@/lib/ads-format";
import { describeRun, rowAction, runErrors, type RunResult } from "@/lib/ads-run";

export type ShownRun = { job: string; id: number | null; status: string; result: RunResult };

const RNP_COLUMNS: Array<[string, string]> = [
  ["spend", "Расход"],
  ["leads", "Лиды"],
  ["cpl", "Цена лида"],
  ["sales", "Продажи"],
  ["revenue", "Выручка"],
  ["roas", "ROAS"],
];

/** Подробный итог одного запуска: только что сделанного или из истории. */
export default function AdsRunResult({
  run,
  nameOf,
  onClose,
}: {
  run: ShownRun;
  nameOf: (id: string) => string;
  onClose: () => void;
}) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
    box.current?.focus({ preventScroll: true });
  }, [run]);

  const blocks = describeRun(run.job, run.result);
  const errors = runErrors(run.result);
  const skipped = Object.keys(run.result.skipped ?? {});

  return (
    <section ref={box} tabIndex={-1} className="mads-card mads-result" aria-label="Результат запуска">
      <div className="mads-card__top">
        <h2 className="mads-h">
          {jobLabel(run.job)}
          {run.id ? `, запуск #${run.id}` : ""}
        </h2>
        <div className="mads-result__side">
          <AdsStatus status={run.status} />
          <button type="button" className="mads-close" aria-label="Закрыть результат" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      {run.result.error && <AdsNote tone="error">{run.result.error}</AdsNote>}
      {errors.length > 0 && (
        <AdsNote tone="error">
          {errors.map(({ id, text }, i) => (
            <p key={i}>
              <strong>{nameOf(id)}:</strong> {text}
            </p>
          ))}
        </AdsNote>
      )}
      {blocks.map((block) => (
        <div key={block.id} className="mads-result__block">
          <h3>{nameOf(block.id)}</h3>
          {block.lines.length > 0 && (
            <ul>
              {block.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {block.rows && block.rows.length > 0 && (() => {
            const hasData = block.rows.some((row) => row.data);
            return (
            <div className="mads-table" tabIndex={0} role="region" aria-label={`РНП, ${nameOf(block.id)}`}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Дата</th>
                    <th scope="col">Строка</th>
                    <th scope="col" className="is-num">№</th>
                    {hasData &&
                      RNP_COLUMNS.map(([key, label]) => (
                        <th key={key} scope="col" className="is-num">
                          {label}
                        </th>
                      ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, idx) => (
                    <tr key={`${row.date}-${idx}`}>
                      <td>{formatStamp(row.date)}</td>
                      <td>{rowAction(row.action)}</td>
                      <td className="is-num">{row.row ?? "—"}</td>
                      {hasData &&
                        RNP_COLUMNS.map(([key]) => (
                          <td key={key} className="is-num">
                            {row.data ? formatAmount(row.data[key]) : "—"}
                          </td>
                        ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            );
          })()}
          {block.text && <pre>{block.text}</pre>}
          {block.warnings.map((text) => (
            <p key={text} className="mads-danger">
              {text}
            </p>
          ))}
        </div>
      ))}
      {!blocks.length && !errors.length && !run.result.error && <p>Подробностей у этого запуска нет.</p>}
      {skipped.length > 0 && (
        <p className="mads-foot">Пропущены, задача для них выключена: {skipped.map(nameOf).join(", ")}</p>
      )}
      <details className="mads-json">
        <summary>JSON</summary>
        <pre>{JSON.stringify(run, null, 2)}</pre>
      </details>
    </section>
  );
}
