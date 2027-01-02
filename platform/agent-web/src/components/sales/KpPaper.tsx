import type { BuiltKp } from "@/lib/kp-builder";

/** Белый лист КП: его видит и печатает в PDF клиент. */
export default function KpPaper({
  kp,
  contact,
  price,
  note,
  manager,
  hidden,
}: {
  kp: BuiltKp;
  contact: string;
  price: string;
  note: string;
  manager: string;
  hidden: boolean;
}) {
  return (
    <article className="mpaper" data-hidden={hidden} aria-label="Предложение для клиента">
      <header className="mpaper-head">
        <div>
          <p className="mpaper-brand">
            <b>.maydi</b> Коммерческое предложение
          </p>
          <h2>{kp.headline}</h2>
          <p>{kp.intro}</p>
        </div>
        <div className="mpaper-grade mkp-term">
          <span>Запуск</span>
          <strong>{kp.estimatedSetup}</strong>
          <span>Модулей: {kp.selectedItems.length}</span>
        </div>
      </header>

      <dl className="mkp-facts">
        {contact && <Fact label="Для кого" value={contact} />}
        <Fact label="Формат" value={kp.deploymentLabel} />
        {price && <Fact label="Условия" value={price} />}
      </dl>

      <section>
        <h3>Что входит</h3>
        {kp.selectedItems.length === 0 ? (
          <p>Модули не выбраны.</p>
        ) : (
          <ol className="mkp-items">
            {kp.selectedItems.map((item, i) => (
              <li key={item.id}>
                <div>
                  <b>
                    {i + 1}. {item.title}
                  </b>
                  <span>{item.setupTime}</span>
                </div>
                <p>{item.expectedOutcome}</p>
                <ul>
                  {item.features.slice(0, 3).map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </section>

      {kp.requirements.length > 0 && (
        <section>
          <h3>Что нужно от вас</h3>
          <ul className="mkp-needs">
            {kp.requirements.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3>Как проходит запуск</h3>
        <ol className="mpaper-grid mkp-steps">
          {kp.launchSteps.map((step, i) => (
            <li key={step}>
              <span>Шаг {i + 1}</span>
              <p>{step}</p>
            </li>
          ))}
        </ol>
      </section>

      {note && (
        <section className="mpaper-ai">
          <h3>Дополнительно</h3>
          <p>{note}</p>
        </section>
      )}

      <footer>
        <span>maydi, система продаж</span>
        <span>{manager ? `Менеджер: ${manager}` : "Покажем на примере за 20 минут"}</span>
      </footer>
    </article>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
