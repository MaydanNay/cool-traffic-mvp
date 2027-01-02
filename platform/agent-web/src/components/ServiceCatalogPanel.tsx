"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Check, Clock, Plus, Search } from "lucide-react";
import CatalogLeadForm from "@/components/CatalogLeadForm";
import CatalogCard from "@/components/catalog/CatalogCard";
import CatalogHeader, { CATALOG_NAV } from "@/components/catalog/CatalogHeader";
import CatalogIcon from "@/components/catalog/CatalogIcon";
import HalftoneMark from "@/components/catalog/HalftoneMark";
import IntegrationLogo from "@/components/catalog/IntegrationLogo";
import {
  CATALOG_BUNDLES,
  formatServicesCountRu,
  getBundleServices,
} from "@/lib/catalog-bundles";
import {
  CATALOG_INTEGRATIONS,
  INTEGRATION_GROUPS,
  getIntegrationById,
  getServiceIntegrationIds,
  getServiceIntegrations,
  type IntegrationId,
} from "@/lib/catalog-integrations";
import {
  CATALOG_CATEGORIES,
  CATALOG_GROUPS,
  SERVICE_CATALOG,
  type CatalogCategory,
  type ServiceCatalogItem,
} from "@/lib/service-catalog";
import { catalogCopy } from "@/lib/catalog-copy";

function buildClientChecklist(items: ServiceCatalogItem[]): string {
  const lines = [
    "Подборка интеграций и сервисов для запуска:",
    "",
    ...items.map((item, idx) => {
      const reqs = item.clientRequirements.map((r) => `  • ${r}`).join("\n");
      return `${idx + 1}. ${item.title} (срок: ${item.setupTime})\n${item.summary}\nЧто потребуется для запуска:\n${reqs}`;
    }),
  ];
  return lines.join("\n\n");
}

const PROCESS_STEPS = [
  { step: "01", title: "Выбираете модули", text: "Один или сразу несколько." },
  { step: "02", title: "Передаёте доступы", text: "По готовому чек-листу." },
  { step: "03", title: "Запускаем за 1–3 дня", text: "Настраиваем, тестируем, передаём команде." },
];

const FAQ_ITEMS = [
  { q: "Можно подключить один сервис?", a: "Да. Остальные добавите позже." },
  { q: "У нас amoCRM или Битрикс24. Подойдёт?", a: "Да. Ваши воронки останутся как есть." },
  {
    q: "Как быстро запуск?",
    a: "Google Календарь и ИИ-аудит в день обращения. AI-продавец, трекер и аналитика за 1–3 рабочих дня.",
  },
  {
    q: "Где хранятся данные?",
    a: "На защищённом сервере, отдельно для каждой компании. Третьим лицам не передаём.",
  },
];

const CATEGORY_COUNTS = new Map(
  CATALOG_CATEGORIES.map((cat) => [
    cat.id,
    SERVICE_CATALOG.filter((item) => cat.id === "all" || item.category === cat.id).length,
  ])
);

const INTEGRATION_COUNTS = new Map<IntegrationId, number>(
  CATALOG_INTEGRATIONS.map((integration) => [
    integration.id,
    SERVICE_CATALOG.filter((item) => getServiceIntegrationIds(item.id).includes(integration.id)).length,
  ])
);

export default function ServiceCatalogPanel({
  authenticated,
  enabledModules,
  initialSelectedIds,
}: {
  authenticated: boolean;
  enabledModules: string[];
  initialSelectedIds?: string[];
}) {
  const [category, setCategory] = useState<CatalogCategory>("all");
  const [search, setSearch] = useState("");
  const [integrationFilter, setIntegrationFilter] = useState<IntegrationId | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>(() => initialSelectedIds ?? []);
  const [copiedChecklist, setCopiedChecklist] = useState(false);
  const [leadModalOpen, setLeadModalOpen] = useState(false);
  const [selectedPackage, setSelectedPackage] = useState<string | undefined>(undefined);

  const enabledSet = useMemo(() => new Set(enabledModules), [enabledModules]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return SERVICE_CATALOG.filter((item) => {
      if (category !== "all" && item.category !== category) return false;
      if (integrationFilter && !getServiceIntegrationIds(item.id).includes(integrationFilter)) {
        return false;
      }
      if (!q) return true;
      // Ищем и по кратким текстам на экране, и по полным описаниям, и по названиям интеграций.
      const copy = catalogCopy(item);
      const integrationTerms = getServiceIntegrations(item.id).flatMap((i) => [
        i.label,
        i.shortLabel,
        ...i.keywords,
      ]);
      return [
        copy.title,
        copy.subtitle,
        ...copy.features,
        item.title,
        item.subtitle,
        item.summary,
        ...item.features,
        ...integrationTerms,
      ].some((text) => text.toLowerCase().includes(q));
    });
  }, [category, integrationFilter, search]);

  const activeIntegration = integrationFilter ? getIntegrationById(integrationFilter) : null;

  const selectedItems = useMemo(
    () => SERVICE_CATALOG.filter((item) => selectedIds.includes(item.id)),
    [selectedIds]
  );

  const resetFilters = () => {
    setCategory("all");
    setSearch("");
    setIntegrationFilter(null);
  };

  const handleToggleIntegration = (id: IntegrationId) => {
    if (integrationFilter === id) {
      setIntegrationFilter(null);
      return;
    }
    setCategory("all");
    setIntegrationFilter(id);
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("solutions")?.scrollIntoView({
      behavior: prefersReduced ? "auto" : "smooth",
    });
  };

  const showGroups = category === "all" && !search.trim() && !integrationFilter;

  const renderCard = (item: ServiceCatalogItem, wide = false) => (
    <CatalogCard
      key={item.id}
      item={item}
      wide={wide}
      connected={authenticated && Boolean(item.moduleKey && enabledSet.has(item.moduleKey))}
      selected={selectedIds.includes(item.id)}
      onToggle={() => toggleSelect(item.id)}
    />
  );

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleCopyPackage = async () => {
    if (selectedItems.length === 0) return;
    const text = buildClientChecklist(selectedItems);
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedChecklist(true);
    setTimeout(() => setCopiedChecklist(false), 2200);
  };

  return (
    <>
      <CatalogHeader>
        {authenticated ? (
          <Link href="/superadmin/workspaces" className="mcat-btn mcat-btn--quiet">
            Настройка модулей
          </Link>
        ) : (
          <Link href="/login" className="mcat-btn mcat-btn--quiet">
            Войти
          </Link>
        )}
      </CatalogHeader>

      <main>
        <section className="mcat-hero">
          <div className="mcat-wrap">
            <div className="mcat-hero__grid">
              <div className="mcat-hero__text">
                <p className="mcat-hero__label mcat-mono">[ Каталог решений ]</p>
                <h1>
                  AI-сервисы для <br />
                  продаж, рекламы и команды
                </h1>
                <p className="mcat-hero__lead">
                  Подключаем под ваши процессы. Запуск от 15 минут.
                </p>
                <div className="mcat-hero__actions">
                  <a href="#bundles" className="mcat-btn mcat-btn--primary">
                    Полные решения
                  </a>
                  <a href="#solutions" className="mcat-btn mcat-btn--quiet">
                    Собрать своё
                  </a>
                </div>
              </div>
              <HalftoneMark />
            </div>
          </div>
        </section>

        <section id="bundles" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Полные решения</h2>
            <p className="mcat-section__lead">
              Готовые комплексы из связанных сервисов под ключ. Нажмите на решение, чтобы посмотреть все подключённые сервисы.
            </p>
            <div className="mcat-bundles">
              {CATALOG_BUNDLES.map((bundle) => {
                const services = getBundleServices(bundle);
                const preview = services.slice(0, 4);
                const restCount = services.length - preview.length;
                return (
                  <article
                    key={bundle.id}
                    className={`mcat-bundle ${bundle.featured ? "mcat-bundle--featured" : ""}`}
                  >
                    <div className="mcat-bundle__top">
                      <span className="mcat-icon">
                        <CatalogIcon id={bundle.iconId} size={22} />
                      </span>
                      <div className="mcat-bundle__meta">
                        <span className="mcat-bundle__badge">{bundle.badge}</span>
                        <span className="mcat-bundle__count">
                          {formatServicesCountRu(services.length)}
                        </span>
                      </div>
                    </div>
                    <h3 className="mcat-bundle__title">
                      <Link href={`/catalog/solutions/${bundle.id}`}>{bundle.title}</Link>
                    </h3>
                    <p className="mcat-bundle__sub">{bundle.subtitle}</p>
                    <ul className="mcat-bundle__list">
                      {preview.map((service) => (
                        <li key={service.id}>
                          <Check size={15} aria-hidden="true" />
                          <span>{catalogCopy(service).title}</span>
                        </li>
                      ))}
                      {restCount > 0 && (
                        <li className="mcat-bundle__more">+ ещё {formatServicesCountRu(restCount)}</li>
                      )}
                    </ul>
                    <div className="mcat-bundle__foot">
                      <span className="mcat-time">
                        <Clock size={14} aria-hidden="true" />
                        Запуск: {bundle.setupTime}
                      </span>
                      <span className="mcat-bundle__cta">Смотреть состав →</span>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="solutions" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Соберите своё решение</h2>
            <p className="mcat-section__lead">
              Или выберите отдельные сервисы — каждый работает самостоятельно и подключается поверх вашей текущей CRM.
            </p>

            <div className="mcat-toolbar">
              <div className="mcat-tabs" role="group" aria-label="Категория решений">
                {CATALOG_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className="mcat-tab"
                    aria-pressed={category === cat.id}
                    onClick={() => setCategory(cat.id)}
                  >
                    {cat.label}
                    <span>{CATEGORY_COUNTS.get(cat.id)}</span>
                  </button>
                ))}
              </div>
              <label className="mcat-search">
                <Search size={17} aria-hidden="true" />
                <span className="sr-only">Поиск по каталогу</span>
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Название или функция"
                />
              </label>
            </div>

            {activeIntegration && (
              <div className="mcat-active-filter">
                <span className="mcat-active-filter__label">
                  <IntegrationLogo id={activeIntegration.id} size={16} />
                  Интеграция: <strong>{activeIntegration.label}</strong>
                </span>
                <button
                  type="button"
                  className="mcat-active-filter__clear"
                  onClick={() => setIntegrationFilter(null)}
                >
                  Сбросить
                </button>
              </div>
            )}

            {showGroups ? (
              CATALOG_GROUPS.map((group) => (
                <div key={group.title} className="mcat-group">
                  <div className="mcat-group__head">
                    <h3>{group.title}</h3>
                    <p>{group.description}</p>
                  </div>
                  <div className="mcat-grid">
                    {SERVICE_CATALOG.filter((item) => group.categories.includes(item.category)).map(
                      (item) => renderCard(item)
                    )}
                  </div>
                </div>
              ))
            ) : (
              <>
                <p className="sr-only" role="status">
                  Найдено решений: {filteredItems.length}
                </p>
                {filteredItems.length > 0 ? (
                  <div className="mcat-group">
                    <div className="mcat-grid">{filteredItems.map((item) => renderCard(item))}</div>
                  </div>
                ) : (
                  <div className="mcat-empty">
                    <p>Ничего не нашлось.</p>
                    <button type="button" className="mcat-btn mcat-btn--quiet" onClick={resetFilters}>
                      Показать все
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        <section id="ecosystem" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">С чем внедряем любое решение</h2>
            <p className="mcat-section__lead">
              Подключаемся к вашим CRM, мессенджерам, рекламе и учётным системам. Нажмите на сервис, чтобы увидеть подходящие решения.
            </p>
            <div className="mcat-eco-grid">
              {INTEGRATION_GROUPS.map((group) => {
                const items = CATALOG_INTEGRATIONS.filter((i) => i.group === group.id);
                return (
                  <div key={group.id} className="mcat-eco-group">
                    <h3>{group.title}</h3>
                    <div className="mcat-eco-list">
                      {items.map((integration) => {
                        const count = INTEGRATION_COUNTS.get(integration.id) ?? 0;
                        const active = integrationFilter === integration.id;
                        return (
                          <button
                            key={integration.id}
                            type="button"
                            className="mcat-eco-item"
                            aria-pressed={active}
                            onClick={() => handleToggleIntegration(integration.id)}
                          >
                            <IntegrationLogo id={integration.id} size={20} />
                            <span>{integration.label}</span>
                            {count > 0 && <span className="mcat-eco-item__count">{count}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mcat-eco-custom">
              <div className="mcat-eco-custom__text">
                <h3>Нет вашего сервиса в списке?</h3>
                <p>
                  Подключим любую CRM, АТС, учётную систему или внутренний сервис через API и вебхуки — просто напишите, с чем вы работаете.
                </p>
              </div>
              <button
                type="button"
                className="mcat-btn mcat-btn--quiet"
                onClick={() => {
                  setSelectedPackage("Индивидуальная интеграция");
                  setLeadModalOpen(true);
                }}
              >
                Обсудить интеграцию
              </button>
            </div>
          </div>
        </section>

        <section id="process" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Как запускаем</h2>
            <ol className="mcat-steps">
              {PROCESS_STEPS.map((s) => (
                <li key={s.step}>
                  <span className="mcat-mono">{s.step}</span>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="faq" className="mcat-section">
          <div className="mcat-wrap mcat-split">
            <h2 className="mcat-section__title">Вопросы</h2>
            <div className="mcat-faq">
              {FAQ_ITEMS.map((item) => (
                <details key={item.q}>
                  <summary>
                    {item.q}
                    <Plus size={20} aria-hidden="true" />
                  </summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section id="request" className="mcat-section">
          <div className="mcat-wrap mcat-split">
            <div>
              <h2 className="mcat-section__title">Расскажите о задаче</h2>
              <p className="mcat-section__lead">
                Предложим состав и посчитаем стоимость.
              </p>
            </div>
            <CatalogLeadForm
              variant="inline"
              selectedItems={selectedItems}
              initialPackage={selectedPackage}
              onClearPackage={() => setSelectedPackage(undefined)}
            />
          </div>
        </section>
      </main>

      <footer className="mcat-wrap">
        <div className="mcat-footer">
          <div>maydi</div>
          <nav aria-label="Разделы внизу страницы">
            {CATALOG_NAV.map((item) => (
              <Link key={item.href} href={item.href}>
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>

      {selectedItems.length > 0 && (
        <section className="mcat-tray" aria-label="Ваша подборка">
          <div className="mcat-tray__bar">
            <div className="mcat-tray__text">
              <strong>В подборке: {selectedItems.length}</strong>
              <span>{selectedItems.map((item) => catalogCopy(item).title).join(", ")}</span>
            </div>
            <div className="mcat-tray__actions">
              <button type="button" className="mcat-btn mcat-btn--quiet" onClick={() => setSelectedIds([])}>
                Сбросить
              </button>
              <button type="button" className="mcat-btn mcat-btn--quiet" onClick={handleCopyPackage}>
                {copiedChecklist ? "Скопировано" : "Чек-лист"}
              </button>
              <button
                type="button"
                className="mcat-btn mcat-btn--primary"
                onClick={() => {
                  setSelectedPackage(undefined);
                  setLeadModalOpen(true);
                }}
              >
                Оставить заявку
              </button>
            </div>
          </div>
        </section>
      )}

      {leadModalOpen && (
        <CatalogLeadForm
          variant="modal"
          selectedItems={selectedItems}
          initialPackage={selectedPackage}
          onClearPackage={() => setSelectedPackage(undefined)}
          onClose={() => setLeadModalOpen(false)}
        />
      )}
    </>
  );
}
