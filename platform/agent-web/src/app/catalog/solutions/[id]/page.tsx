import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, Circle, Clock } from "lucide-react";
import CatalogBundleActions from "@/components/CatalogBundleActions";
import CatalogHeader from "@/components/catalog/CatalogHeader";
import CatalogIcon from "@/components/catalog/CatalogIcon";
import IntegrationLogo from "@/components/catalog/IntegrationLogo";
import { getClientBrand } from "@/lib/brand";
import {
  formatServicesCountRu,
  getBundleIntegrations,
  getBundleServices,
  getCatalogBundleById,
} from "@/lib/catalog-bundles";
import { catalogCopy } from "@/lib/catalog-copy";
import { getServiceIntegrations } from "@/lib/catalog-integrations";
import { buildOgMetadata } from "@/lib/og-metadata";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const bundle = getCatalogBundleById((await params).id);
  const h = await headers();
  if (!bundle) {
    return buildOgMetadata({
      headers: h,
      title: "maydi — Каталог решений",
      description: "Готовые комплексы AI-сервисов для продаж, рекламы и управления командой.",
      pathname: "/catalog",
    });
  }
  return buildOgMetadata({
    headers: h,
    title: `${bundle.title} — maydi`,
    description: bundle.subtitle,
    pathname: `/catalog/solutions/${bundle.id}`,
  });
}

export default async function CatalogBundleDetailPage({ params }: Props) {
  if (getClientBrand()) notFound();
  const { id } = await params;
  const bundle = getCatalogBundleById(id);
  if (!bundle) {
    notFound();
  }

  const services = getBundleServices(bundle);
  const integrations = getBundleIntegrations(bundle);

  const result = (
    <section className="mcat-result">
      <h2>Результат</h2>
      <p>{bundle.outcome}</p>
    </section>
  );

  return (
    <>
      <CatalogHeader>
        <Link href="/catalog#bundles" className="mcat-btn mcat-btn--quiet">
          Все решения
        </Link>
      </CatalogHeader>

      <main className="mcat-wrap mcat-detail">
        <div>
          <Link href="/catalog#bundles" className="mcat-back">
            <ArrowLeft size={17} aria-hidden="true" /> Каталог
          </Link>
          <br />
          <div className="mcat-bundle-detail-head">
            <span className="mcat-icon mcat-detail__icon">
              <CatalogIcon id={bundle.iconId} size={27} />
            </span>
            <span className="mcat-bundle__badge mcat-bundle__badge--detail">
              {bundle.badge} · {formatServicesCountRu(services.length)}
            </span>
          </div>
          <h1>{bundle.title}</h1>
          <p className="mcat-detail__sub">{bundle.subtitle}</p>
          <p className="mcat-detail__lead">{bundle.description}</p>

          <div className="mcat-only-narrow">{result}</div>

          <div className="mcat-detail__body">
            <section className="mcat-block">
              <h2>Какие сервисы подключены в этом решении</h2>
              <div className="mcat-bundle-services">
                {services.map((service) => {
                  const copy = catalogCopy(service);
                  const serviceIntegrations = getServiceIntegrations(service.id);
                  return (
                    <article key={service.id} className="mcat-bundle-svc">
                      <div className="mcat-bundle-svc__head">
                        <span className="mcat-icon mcat-bundle-svc__icon">
                          <CatalogIcon id={service.id} size={20} />
                        </span>
                        <h3 className="mcat-bundle-svc__title">
                          <Link href={`/catalog/${service.id}`}>{copy.title}</Link>
                        </h3>
                      </div>
                      <p className="mcat-bundle-svc__sub">{copy.subtitle}</p>
                      {serviceIntegrations.length > 0 && (
                        <div
                          className="mcat-card__logos"
                          aria-label={`Интеграции: ${serviceIntegrations.map((i) => i.label).join(", ")}`}
                        >
                          {serviceIntegrations.slice(0, 6).map((integration) => (
                            <span
                              key={integration.id}
                              className="mcat-logo-pill"
                              title={integration.label}
                              data-tip={integration.label}
                            >
                              <IntegrationLogo id={integration.id} size={17} />
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="mcat-bundle-svc__foot">
                        <span className="mcat-time">
                          <Clock size={14} aria-hidden="true" />
                          {service.setupTime}
                        </span>
                        <span className="mcat-bundle-svc__more">Подробнее →</span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>

            <section className="mcat-block">
              <h2>Что даёт работа в связке</h2>
              <ul className="mcat-checks">
                {bundle.highlights.map((item) => (
                  <li key={item}>
                    <Check size={16} aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
            </section>

            <section className="mcat-block">
              <h2>Как запускаем</h2>
              <ol className="mcat-flow">
                {bundle.launchSteps.map((step, idx) => (
                  <li key={step}>
                    <span className="mcat-mono">{idx + 1}</span>
                    <p>{step}</p>
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </div>

        <div className="mcat-side">
          <div className="mcat-only-wide">{result}</div>
          <aside className="mcat-aside">
            <dl className="mcat-facts">
              <div>
                <dt>Срок запуска</dt>
                <dd className="is-big">{bundle.setupTime}</dd>
              </div>
              <div>
                <dt>Подключено сервисов</dt>
                <dd>{formatServicesCountRu(services.length)}</dd>
              </div>
              <div>
                <dt>Кому подходит</dt>
                <dd>{bundle.forWhom}</dd>
              </div>
            </dl>
            {integrations.length > 0 && (
              <>
                <h2>С чем работает</h2>
                <ul className="mcat-aside__logos">
                  {integrations.map((integration) => (
                    <li key={integration.id} className="mcat-aside__logo-chip">
                      <IntegrationLogo id={integration.id} size={16} />
                      <span>{integration.label}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <h2>Что нужно от вас</h2>
            <ul className="mcat-checks mcat-checks--todo">
              {bundle.requirements.map((req) => (
                <li key={req}>
                  <Circle size={9} aria-hidden="true" />
                  {req}
                </li>
              ))}
            </ul>
            <CatalogBundleActions bundle={bundle} services={services} />
          </aside>
        </div>
      </main>

      <footer className="mcat-wrap">
        <div className="mcat-footer">
          <div>maydi</div>
        </div>
      </footer>
    </>
  );
}
