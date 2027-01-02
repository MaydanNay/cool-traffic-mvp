import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, Circle } from "lucide-react";
import CatalogDetailActions from "@/components/CatalogDetailActions";
import CatalogHeader from "@/components/catalog/CatalogHeader";
import CatalogIcon from "@/components/catalog/CatalogIcon";
import IntegrationLogo from "@/components/catalog/IntegrationLogo";
import { catalogCopy } from "@/lib/catalog-copy";
import { getServiceIntegrations } from "@/lib/catalog-integrations";
import { getClientBrand } from "@/lib/brand";
import { buildOgMetadata } from "@/lib/og-metadata";
import { getServiceCatalogItemById } from "@/lib/service-catalog";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const item = getServiceCatalogItemById((await params).id);
  const h = await headers();
  if (!item) {
    return buildOgMetadata({
      headers: h,
      title: "maydi — Каталог решений",
      description: "Готовые AI-сервисы для продаж, рекламы и управления командой. Запуск за 1–3 дня.",
      pathname: "/catalog",
    });
  }
  return buildOgMetadata({
    headers: h,
    title: `${catalogCopy(item).title} — maydi`,
    description: item.subtitle,
    pathname: `/catalog/${item.id}`,
  });
}

export default async function CatalogItemDetailPage({ params }: Props) {
  if (getClientBrand()) notFound();
  const { id } = await params;
  const item = getServiceCatalogItemById(id);
  if (!item) {
    notFound();
  }
  const copy = catalogCopy(item);
  const integrations = getServiceIntegrations(item.id);

  // На экране виден один из двух экземпляров: на компьютере справа, на телефоне под описанием.
  // Так порядок в разметке совпадает с видимым, и экранный диктор читает блоки по порядку.
  const result = (
    <section className="mcat-result">
      <h2>Результат</h2>
      <p>{copy.outcome}</p>
    </section>
  );

  return (
    <>
      <CatalogHeader>
        <Link href="/catalog#solutions" className="mcat-btn mcat-btn--quiet">
          Все решения
        </Link>
      </CatalogHeader>

      <main className="mcat-wrap mcat-detail">
        <div>
          <Link href="/catalog#solutions" className="mcat-back">
            <ArrowLeft size={17} aria-hidden="true" /> Каталог
          </Link>
          <br />
          <span className="mcat-icon mcat-detail__icon">
            <CatalogIcon id={item.id} size={27} />
          </span>
          <h1>{copy.title}</h1>
          <p className="mcat-detail__sub">{copy.subtitle}</p>

          <div className="mcat-only-narrow">{result}</div>

          <div className="mcat-detail__body">
            {copy.why.length > 0 && (
              <section className="mcat-block">
                <h2>Почему это нужно бизнесу</h2>
                <div className="mcat-why">
                  {copy.why.map((point) => (
                    <article key={point.title} className="mcat-why__card">
                      <h3>{point.title}</h3>
                      <p>{point.text}</p>
                    </article>
                  ))}
                </div>
              </section>
            )}

            <section className="mcat-block">
              <h2>Как работает</h2>
              <ol className="mcat-flow">
                {copy.steps.map((step, idx) => (
                  <li key={step}>
                    <span className="mcat-mono">{idx + 1}</span>
                    <p>{step}</p>
                  </li>
                ))}
              </ol>
            </section>

            <section className="mcat-block">
              <h2>Что входит</h2>
              <ul className="mcat-checks">
                {copy.features.map((feature) => (
                  <li key={feature}>
                    <Check size={16} aria-hidden="true" />
                    {feature}
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>

        <div className="mcat-side">
          <div className="mcat-only-wide">{result}</div>
          <aside className="mcat-aside">
            <dl className="mcat-facts">
              <div>
                <dt>Срок запуска</dt>
                <dd className="is-big">{item.setupTime}</dd>
              </div>
              <div>
                <dt>Кому подходит</dt>
                <dd>{copy.forWhom}</dd>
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
              {copy.needs.map((req) => (
                <li key={req}>
                  <Circle size={9} aria-hidden="true" />
                  {req}
                </li>
              ))}
            </ul>
            <CatalogDetailActions item={item} />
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
