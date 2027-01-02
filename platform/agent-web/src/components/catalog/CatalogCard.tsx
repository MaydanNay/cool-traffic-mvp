import Link from "next/link";
import { Check, Clock, Plus } from "lucide-react";
import CatalogIcon from "@/components/catalog/CatalogIcon";
import IntegrationLogo from "@/components/catalog/IntegrationLogo";
import { catalogCopy } from "@/lib/catalog-copy";
import { getServiceIntegrations } from "@/lib/catalog-integrations";
import type { ServiceCatalogItem } from "@/lib/service-catalog";

export default function CatalogCard({
  item,
  wide = false,
  connected = false,
  selected,
  onToggle,
}: {
  item: ServiceCatalogItem;
  wide?: boolean;
  connected?: boolean;
  selected: boolean;
  onToggle: () => void;
}) {
  const copy = catalogCopy(item);
  const integrations = getServiceIntegrations(item.id);

  return (
    <article
      className={`mcat-card ${wide ? "mcat-card--wide" : ""} ${selected ? "is-selected" : ""}`}
    >
      <div className="mcat-card__top">
        <span className="mcat-icon">
          <CatalogIcon id={item.id} />
        </span>
        {connected && (
          <span className="mcat-connected">
            <Check size={15} aria-hidden="true" /> Подключено
          </span>
        )}
      </div>
      <div>
        <h4 className="mcat-card__title">
          <Link href={`/catalog/${item.id}`}>{copy.title}</Link>
        </h4>
        <p className="mcat-card__sub">{copy.subtitle}</p>
        {integrations.length > 0 && (
          <div
            className="mcat-card__logos"
            aria-label={`Интеграции: ${integrations.map((i) => i.label).join(", ")}`}
          >
            {integrations.map((integration) => (
              <Link
                key={integration.id}
                href={`/catalog/${item.id}`}
                className="mcat-logo-pill"
                title={integration.label}
                data-tip={integration.label}
                tabIndex={-1}
                aria-hidden="true"
              >
                <IntegrationLogo id={integration.id} size={18} />
              </Link>
            ))}
          </div>
        )}
      </div>
      <div className="mcat-card__foot">
        <span className="mcat-time">
          <Clock size={14} aria-hidden="true" />
          <span className="sr-only">Срок запуска: </span>
          {item.setupTime}
        </span>
        <button
          type="button"
          className="mcat-pick"
          aria-pressed={selected}
          aria-label={`${copy.title}: ${selected ? "убрать из подборки" : "добавить в подборку"}`}
          onClick={onToggle}
        >
          {selected ? <Check size={16} aria-hidden="true" /> : <Plus size={16} aria-hidden="true" />}
          {selected ? "В подборке" : "В подборку"}
        </button>
      </div>
      {wide && (
        <div className="mcat-card__extra">
          <ul className="mcat-checks">
            {copy.features.map((feature) => (
              <li key={feature}>
                <Check size={16} aria-hidden="true" />
                {feature}
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}
