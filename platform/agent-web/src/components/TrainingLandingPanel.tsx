"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Banknote,
  Briefcase,
  Check,
  Clock,
  Code2,
  LineChart,
  Plus,
  Sparkles,
  Terminal,
  Users,
} from "lucide-react";
import CatalogLeadForm from "@/components/CatalogLeadForm";
import CatalogHeader from "@/components/catalog/CatalogHeader";
import HalftoneMark from "@/components/catalog/HalftoneMark";

const TRAINING_NAV: ReadonlyArray<{ href: string; label: string }> = [
  { href: "#program", label: "Программа" },
  { href: "#pricing", label: "Стоимость" },
  { href: "#process", label: "Как проходит" },
  { href: "#faq", label: "Вопросы" },
  { href: "/catalog", label: "Каталог решений" },
];

const DEFAULT_PACKAGE = "Офлайн-воркшоп Claude Code (2–3 часа · 300 000 ₸)";

const HERO_FACTS = [
  {
    icon: Clock,
    title: "2–3 часа офлайн",
    text: "Живой практикум в вашем офисе или на нашей площадке",
  },
  {
    icon: Banknote,
    title: "300 000 ₸",
    text: "Фиксированная стоимость за команду, без скрытых доплат",
  },
  {
    icon: Terminal,
    title: "На ваших задачах",
    text: "Работаем на реальных файлах, документах и проектах компании",
  },
  {
    icon: Sparkles,
    title: "Сразу в работу",
    text: "Команда уходит с настроенным Claude Code и готовыми шаблонами",
  },
];

const AUDIENCE = [
  {
    icon: Briefcase,
    title: "Руководители и основатели",
    text: "Чтобы быстро собирать прототипы, отчёты, ТЗ и проверять гипотезы без ожидания разработки.",
  },
  {
    icon: Code2,
    title: "Разработчики и техлиды",
    text: "Ускорение фич, рефакторинга, тестов и ревью кода в понятных правилах репозитория.",
  },
  {
    icon: LineChart,
    title: "Маркетинг, продакты и аналитики",
    text: "Обработка таблиц, текстов, исследований, презентаций и автоматизация повторяющихся отчётов.",
  },
  {
    icon: Users,
    title: "Операционка и отдел продаж",
    text: "Разбор документов, чек-листов, КП и переписок прямо в рабочих папках без ручного копирования.",
  },
];

const PROGRAM_MODULES = [
  {
    num: "01",
    time: "30 мин",
    title: "Установка, доступы и настройка среды",
    text: "Разворачиваем Claude Code на ноутбуках команды, проверяем доступы, интерфейс и базовые настройки разрешений без лишних рисков.",
  },
  {
    num: "02",
    time: "45 мин",
    title: "Контекст проекта, файлы и CLAUDE.md",
    text: "Как правильно организовывать рабочие папки, писать правила в CLAUDE.md и давать задачи так, чтобы получать точный результат с первого раза.",
  },
  {
    num: "03",
    time: "45 мин",
    title: "Автоматизация рутины и рабочие сценарии",
    text: "Собираем практические команды, скрипты и шаблоны: разбор таблиц, подготовка документов, генерация черновиков и повторяющиеся операции.",
  },
  {
    num: "04",
    time: "30–45 мин",
    title: "Практика на задачах компании и безопасность",
    text: "Решаем 2–3 реальных кейса вашей команды вживую, разбираем правила работы с конфиденциальными данными и отвечаем на вопросы.",
  },
];

const OUTCOMES = [
  "Настроенный и готовый к работе Claude Code на ноутбуках участников",
  "Готовый шаблон CLAUDE.md, адаптированный под процессы вашей компании",
  "Набор рабочих сценариев и команд для ежедневной рутины",
  "Чёткие правила безопасности: что можно и что нельзя передавать ИИ",
  "План внедрения на первые 2 недели, чтобы навык не забылся после встречи",
  "Памятка по типовым ошибкам и экономии лимитов/времени",
];

const PRICING_PACKS = [
  {
    name: "Офлайн-воркшоп Claude Code",
    badge: "Основной формат",
    meta: "2–3 часа · Офлайн",
    price: "300 000 ₸",
    description: "Практическое занятие для вашей команды на реальных задачах бизнеса.",
    features: [
      "Адаптация программы после короткого брифа",
      "2–3 часа живой практики в вашем офисе или у нас",
      "Разбор реальных файлов и рабочих сценариев компании",
      "Шаблон CLAUDE.md, чек-лист безопасности и памятка",
    ],
    packageName: DEFAULT_PACKAGE,
    cta: "Забронировать за 300 000 ₸",
    featured: true,
  },
  {
    name: "Обучение + внедрение AI-систем",
    badge: "Под задачу",
    meta: "Воркшоп + сервисы maydi",
    price: "По задаче",
    description: "Обучаем команду работе с Claude Code и параллельно внедряем готовые модули под ваши процессы.",
    features: [
      "Офлайн-практикум по Claude Code для команды",
      "Подключение CRM, AI-продавца, аналитики или AI-анализа аудио",
      "Настройка автоматизаций и связок под ваш отдел",
      "Сопровождение запуска и передача документации",
    ],
    packageName: "Обучение Claude Code + внедрение AI-систем maydi",
    cta: "Обсудить формат",
    featured: false,
  },
];

const PROCESS_STEPS = [
  {
    step: "01",
    title: "Короткий бриф (15 мин)",
    text: "Уточняем состав команды, уровень участников и 2–3 приоритетные задачи, которые хотите закрыть.",
  },
  {
    step: "02",
    title: "Подготовка под ваши кейсы",
    text: "Адаптируем примеры и шаблоны CLAUDE.md под вашу сферу, заранее присылаем список подготовки ноутбуков.",
  },
  {
    step: "03",
    title: "2–3 часа офлайн-практики",
    text: "Настраиваем всё вместе, разбираем реальные задачи компании и оставляем готовые инструменты в работу.",
  },
];

const FAQ_ITEMS = [
  {
    q: "Нужно ли сотрудникам уметь программировать?",
    a: "Нет. Claude Code полезен не только разработчикам — мы адаптируем практику под ваш состав: от руководителей и маркетинга до продаж и операционной команды.",
  },
  {
    q: "Сколько человек оптимально для одного воркшопа?",
    a: "Лучше всего формат работает для групп до 12–15 человек: так каждый успевает настроить инструмент и разобрать свои рабочие задачи. Если команда больше — подскажем, как лучше разделить поток.",
  },
  {
    q: "Что нужно подготовить до встречи?",
    a: "Участникам понадобятся ноутбуки, доступ в интернет и подписка/аккаунт для работы с Claude Code. Точный список шагов и проверок пришлём заранее после согласования даты.",
  },
  {
    q: "Где проходит обучение? Возможен ли выезд в офис?",
    a: "Да, приезжаем в ваш офис с живым разбором на месте или проводим занятие на согласованной площадке. Условия выезда за пределы города обсуждаем на брифе.",
  },
  {
    q: "Можно оплатить от ТОО или ИП с документами?",
    a: "Да, работаем по безналичному расчёту с договором и полным комплектом закрывающих документов.",
  },
];

export default function TrainingLandingPanel({
  authenticated,
}: {
  authenticated: boolean;
}) {
  const [leadModalOpen, setLeadModalOpen] = useState(false);
  const [selectedPackage, setSelectedPackage] = useState<string>(DEFAULT_PACKAGE);

  const openModal = (pkg: string) => {
    setSelectedPackage(pkg);
    setLeadModalOpen(true);
  };

  return (
    <>
      <CatalogHeader nav={TRAINING_NAV}>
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
                <p className="mcat-hero__label mcat-mono">[ Корпоративное обучение · Офлайн ]</p>
                <h1>
                  Офлайн-практикум по <br />
                  Claude Code для вашей команды
                </h1>
                <p className="mcat-hero__lead">
                  За 2–3 часа вживую покажем и закрепим на практике, как использовать Claude Code в
                  ежедневной работе — от автоматизации рутины и работы с файлами до создания
                  скриптов и рабочих инструментов под задачи бизнеса.
                </p>
                <div className="mcat-hero__actions">
                  <button
                    type="button"
                    className="mcat-btn mcat-btn--primary"
                    onClick={() => openModal(DEFAULT_PACKAGE)}
                  >
                    Забронировать воркшоп · 300 000 ₸
                  </button>
                  <a href="#program" className="mcat-btn mcat-btn--quiet">
                    Смотреть программу
                  </a>
                </div>
              </div>
              <HalftoneMark />
            </div>

            <div className="mcat-lines">
              {HERO_FACTS.map((fact) => {
                const Icon = fact.icon;
                return (
                  <div key={fact.title} className="mcat-line">
                    <Icon size={24} aria-hidden="true" />
                    <strong>{fact.title}</strong>
                    <p>{fact.text}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <section id="audience" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Кому подойдёт</h2>
            <p className="mcat-section__lead">
              Подстраиваем примеры и практику под ваши отделы — без абстрактной теории.
            </p>
            <div className="mtrain-audience">
              {AUDIENCE.map((item) => {
                const Icon = item.icon;
                return (
                  <article key={item.title} className="mcat-card">
                    <div className="mcat-card__top">
                      <span className="mcat-icon">
                        <Icon size={22} aria-hidden="true" />
                      </span>
                    </div>
                    <h3 className="mcat-card__title">{item.title}</h3>
                    <p className="mcat-card__sub">{item.text}</p>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section id="program" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Программа практикума (2–3 часа)</h2>
            <p className="mcat-section__lead">
              Максимум практики на ноутбуках участников: от первой настройки до решения реальных задач компании.
            </p>
            <div className="mtrain-program">
              {PROGRAM_MODULES.map((mod) => (
                <article key={mod.num} className="mtrain-module">
                  <div className="mtrain-module__top">
                    <span className="mcat-mono mtrain-module__num">Блок {mod.num}</span>
                    <span className="mtrain-time">{mod.time}</span>
                  </div>
                  <h3>{mod.title}</h3>
                  <p>{mod.text}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Что команда унесёт с собой</h2>
            <p className="mcat-section__lead">
              После занятия у вас остаются не слайды, а рабочая среда и готовые шаблоны.
            </p>
            <ul className="mtrain-outcomes">
              {OUTCOMES.map((text) => (
                <li key={text} className="mtrain-outcome">
                  <Check size={18} aria-hidden="true" />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="pricing" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Стоимость и форматы</h2>
            <p className="mcat-section__lead">
              Прозрачная цена за команду — без почасовых сюрпризов.
            </p>
            <div className="mtrain-packs">
              {PRICING_PACKS.map((pack) => (
                <article
                  key={pack.name}
                  className={`mcat-pack ${pack.featured ? "mcat-pack--featured" : ""}`}
                >
                  <div className="mcat-pack__meta">
                    <span>{pack.badge}</span>
                    <span>{pack.meta}</span>
                  </div>
                  <h3>{pack.name}</h3>
                  <div className="mtrain-price">{pack.price}</div>
                  <p>{pack.description}</p>
                  <ul className="mcat-checks">
                    {pack.features.map((feature) => (
                      <li key={feature}>
                        <Check size={16} aria-hidden="true" />
                        {feature}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className={`mcat-btn mcat-btn--block ${pack.featured ? "mcat-btn--ink" : "mcat-btn--quiet"}`}
                    onClick={() => openModal(pack.packageName)}
                  >
                    {pack.cta}
                  </button>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="process" className="mcat-section">
          <div className="mcat-wrap">
            <h2 className="mcat-section__title">Как проходит подготовка</h2>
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
            <h2 className="mcat-section__title">Частые вопросы</h2>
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
              <h2 className="mcat-section__title">Забронировать дату</h2>
              <p className="mcat-section__lead">
                Оставьте контакты — свяжемся, проведём короткий бриф и согласуем удобный день для
                офлайн-практикума.
              </p>
            </div>
            <CatalogLeadForm
              variant="inline"
              sourcePage="training"
              selectedItems={[]}
              initialPackage={DEFAULT_PACKAGE}
              heading="Заявка на офлайн-воркшоп"
              lead="2–3 часа офлайн для вашей команды · 300 000 ₸. Согласуем программу и дату."
              companyLabel="Компания и город"
              companyPlaceholder="Например, ТОО «Пример», Алматы"
              commentLabel="Команда и задачи"
              commentPlaceholder="Сколько человек и какие задачи хотите разобрать?"
              submitLabel="Забронировать"
            />
          </div>

          <div className="mcat-wrap mtrain-cta-banner">
            <div className="mcat-eco-custom">
              <div className="mcat-eco-custom__text">
                <h3>Нужны готовые AI-системы для продаж, рекламы и команды?</h3>
                <p>
                  Посмотрите каталог решений maydi: CRM, AI-продавец, сквозная аналитика, контент и
                  корпоративные системы под ключ.
                </p>
              </div>
              <Link href="/catalog" className="mcat-btn mcat-btn--quiet">
                Открыть каталог maydi
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="mcat-wrap">
        <div className="mcat-footer">
          <div>maydi</div>
          <nav aria-label="Разделы внизу страницы">
            {TRAINING_NAV.map((item) => (
              <Link key={item.href} href={item.href}>
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>

      {leadModalOpen && (
        <CatalogLeadForm
          variant="modal"
          sourcePage="training"
          selectedItems={[]}
          initialPackage={selectedPackage}
          heading="Заявка на офлайн-воркшоп"
          lead="2–3 часа офлайн для вашей команды · 300 000 ₸. Согласуем программу и дату."
          companyLabel="Компания и город"
          companyPlaceholder="Например, ТОО «Пример», Алматы"
          commentLabel="Команда и задачи"
          commentPlaceholder="Сколько человек и какие задачи хотите разобрать?"
          submitLabel="Забронировать"
          onClose={() => setLeadModalOpen(false)}
        />
      )}
    </>
  );
}
