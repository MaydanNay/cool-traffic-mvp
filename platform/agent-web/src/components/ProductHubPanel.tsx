import Link from "next/link";
import { ArrowRight, Check, ChevronRight, ExternalLink, Minus } from "lucide-react";
import HubHeader from "@/components/HubHeader";
import CatalogIcon from "@/components/catalog/CatalogIcon";
import { MAYDI_BRAND, type BrandConfig } from "@/lib/brand";
import type { WorkspaceProductAccess, WorkspaceRole } from "@/lib/product-access";

type Module = { label: string; on: boolean; href?: string };
type Product = {
  id: "sales" | "team" | "ads" | "analytics" | "reputation" | "audio" | "autopost";
  title: string;
  text: string;
  /** Продукт подключён для рабочего пространства. */
  enabled: boolean;
  /** Подключён, но роли пользователя недоступен. */
  denied?: boolean;
  /** Открывается на отдельном поддомене в новой вкладке. */
  external?: boolean;
  href: string;
  modules: Module[];
};

export default function ProductHubPanel({
  userEmail,
  role,
  isPlatformAdmin,
  access,
  defaultSalesHref,
  brand = MAYDI_BRAND,
}: {
  userEmail: string;
  role: WorkspaceRole;
  isPlatformAdmin: boolean;
  access: WorkspaceProductAccess;
  defaultSalesHref: string | null;
  brand?: BrandConfig;
}) {
  const { sales, team, ads, analytics, reputation, audio, autopost } = access;
  const products: Product[] = [
    {
      id: "sales",
      title: "Отдел продаж",
      text: "Заявки, сделки и переписка с клиентами.",
      enabled: sales.enabled,
      href: defaultSalesHref ?? "/crm",
      modules: [
        { label: "CRM и воронка сделок", on: sales.crm, href: "/crm" },
        { label: "AI-продавец и диалоги", on: sales.aiSeller, href: "/sales?tab=chats" },
        { label: "AI-аудит продаж", on: sales.salesAudit, href: "/crm/audit" },
      ],
    },
    {
      id: "team",
      title: "Управление командой",
      text: "Задачи из чата, планёрки, сроки и KPI.",
      enabled: team.enabled,
      denied: role === "viewer",
      href: "/crm/digests",
      modules: [
        { label: "Задачи и планёрки", on: team.enabled },
        { label: "Telegram-трекер задач", on: team.telegramTracker },
        { label: "Google Календарь", on: team.googleCalendar },
      ],
    },
    {
      id: "ads",
      title: "Пульт рекламы",
      text: "Реклама в Meta: расходы, алерты и база связок.",
      enabled: ads.enabled,
      href: "/ads",
      modules: [
        { label: "РНП, алерты и база связок", on: ads.enabled },
        { label: "Связь заявок с рекламой", on: ads.bridge },
      ],
    },
    {
      id: "analytics",
      title: "Аналитика и CAPI",
      text: "Окупаемость объявлений в тенге и отправка продаж в Meta.",
      enabled: analytics.enabled,
      href: "/analytics",
      modules: [
        { label: "Окупаемость объявлений", on: analytics.enabled },
        { label: "База заявок", on: analytics.enabled },
        { label: "Отправка событий в Meta", on: analytics.capiSync },
      ],
    },
    {
      id: "reputation",
      title: "AI-репутация",
      text: "Отзывы в 2ГИС, Google и Яндекс Картах и перехват жалоб.",
      enabled: reputation.enabled,
      href: "/reputation",
      modules: [
        { label: "Запросы оценок и ссылки на карты", on: reputation.enabled },
        { label: "Перехват жалоб с черновиком ответа", on: reputation.enabled },
        { label: "Автозапрос после успешной сделки в CRM", on: reputation.enabled && sales.crm },
      ],
    },
    {
      id: "audio",
      title: "AI-анализ аудио",
      text: "Расшифровка голосовых и встреч (RU/KK), резюме, задачи и разбор диалогов.",
      enabled: audio.enabled,
      href: "/audio",
      modules: [
        { label: "Расшифровка RU/KK на своём сервере", on: audio.enabled },
        { label: "Резюме, задачи и разбор продаж", on: audio.enabled },
        { label: "Свои вопросы по аудиозаписи", on: audio.enabled },
      ],
    },
    {
      id: "autopost",
      title: "Автопостинг",
      text: "Календарь и автопубликация в Telegram, Instagram, Threads, Facebook и YouTube.",
      enabled: autopost.enabled,
      external: true,
      href: autopost.url ?? "/catalog/autoposting",
      modules: [
        { label: "Telegram, Instagram и Threads", on: autopost.enabled },
        { label: "Facebook Pages и YouTube", on: autopost.enabled },
        { label: "Календарь и публикация сейчас", on: autopost.enabled },
      ],
    },
  ];

  // Клиенту на его сервере не показываем продукты, которых у него нет
  const shown = brand.key === "client" ? products.filter((product) => product.enabled) : products;

  return (
    <>
      <HubHeader
        brand={brand}
        userEmail={userEmail}
        isAdmin={role === "admin"}
        isPlatformAdmin={isPlatformAdmin}
      />

      <main className="mcat-wrap mhub-main">
        <h1>{shown.length ? "Выберите продукт" : "Продукты не подключены"}</h1>
        <p className="mhub-lead">
          {shown.length
            ? "У каждого продукта свой кабинет, вход общий."
            : "Администратор сервера включает их в настройках CLIENT_PRODUCTS / CLIENT_MODULES и в «Модулях и доступах»."}
        </p>
        <div className="mhub-grid">
          {shown.map((product) => (
            <ProductCard key={product.id} product={product} isPlatformAdmin={isPlatformAdmin} />
          ))}
        </div>
      </main>
    </>
  );
}

function ProductCard({ product, isPlatformAdmin }: { product: Product; isPlatformAdmin: boolean }) {
  const { id, title, text, enabled, denied, href, modules } = product;
  const open = enabled && !denied;
  const status = !enabled ? "Не подключён" : denied ? "Нет доступа" : "Подключён";

  return (
    <article className={`mhub-card ${open ? "is-on" : ""}`}>
      <div className="mhub-card__top">
        <span className="mcat-icon">
          <CatalogIcon id={id} />
        </span>
        <h2>{title}</h2>
        <span className={`mhub-status ${open ? "is-on" : ""}`}>{status}</span>
      </div>
      <p>{text}</p>
      <ul className="mhub-modules">
        {modules.map((module) => (
          <li key={module.label}>
            <ModuleRow {...module} on={enabled && module.on} href={open ? module.href : undefined} />
          </li>
        ))}
      </ul>
      {open ? (
        product.external ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="mcat-btn mhub-open"
            aria-label={`Открыть: ${title}`}
          >
            Открыть <ExternalLink size={16} aria-hidden="true" />
          </a>
        ) : (
          <Link href={href} className="mcat-btn mhub-open" aria-label={`Открыть: ${title}`}>
            Открыть <ArrowRight size={17} aria-hidden="true" />
          </Link>
        )
      ) : enabled ? (
        <p className="mhub-status">Наблюдателю этот раздел закрыт</p>
      ) : (
        <Link
          href={isPlatformAdmin ? "/superadmin/workspaces" : "/catalog"}
          className="mcat-btn mcat-btn--quiet"
          aria-label={`${isPlatformAdmin ? "Подключить" : "Подробнее в каталоге"}: ${title}`}
        >
          {isPlatformAdmin ? "Подключить" : "Подробнее в каталоге"}
        </Link>
      )}
    </article>
  );
}

function ModuleRow({ label, on, href }: Module) {
  if (on && href) {
    return (
      <Link href={href} className="mhub-module">
        <Check size={16} aria-hidden="true" />
        <span>{label}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    );
  }
  return (
    <div className={`mhub-module ${on ? "" : "is-off"}`}>
      {on ? <Check size={16} aria-hidden="true" /> : <Minus size={16} aria-hidden="true" />}
      <span>{label}</span>
      {!on && <small>не подключён</small>}
    </div>
  );
}
