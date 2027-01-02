import {
  CATALOG_INTEGRATIONS,
  getServiceIntegrationIds,
  type CatalogIntegration,
  type IntegrationId,
} from "@/lib/catalog-integrations";
import { SERVICE_CATALOG, type ServiceCatalogItem } from "@/lib/service-catalog";

export type CatalogBundle = {
  id: string;
  title: string;
  badge: string;
  subtitle: string;
  description: string;
  iconId: string;
  setupTime: string;
  forWhom: string;
  outcome: string;
  serviceIds: string[];
  highlights: string[];
  launchSteps: string[];
  requirements: string[];
  featured?: boolean;
};

export const CATALOG_BUNDLES: CatalogBundle[] = [
  {
    id: "sales-department",
    title: "Отдел продаж под ключ",
    badge: "Популярный",
    subtitle: "От первого входящего сообщения до контроля каждого звонка и готового КП.",
    description:
      "Полный контур продаж в единой связке: заявки из мессенджеров и с сайта сразу попадают в воронку с привязкой к рекламе, AI-продавец отвечает 24/7, голосовой AI прозванивает новые лиды, а ИИ-аудит следит за качеством переписок и звонков менеджеров.",
    iconId: "sales",
    setupTime: "2–4 дня",
    forWhom:
      "Клиникам, автосалонам, недвижимости, онлайн-школам и B2B-отделам, которым нужен предсказуемый поток закрытых сделок без потери лидов.",
    outcome:
      "Ни одной пропущенной заявки, мгновенная обработка 24/7, прозрачный контроль переписок и звонков и рост конверсии в оплату.",
    serviceIds: [
      "crm-attribution",
      "ai-seller",
      "ai-voice-sales",
      "sales-ai-audit",
      "sales-call-audit",
      "kp-generator",
    ],
    highlights: [
      "Единая карточка клиента: переписки, звонки, квалификация hot/warm/cold, задачи и отправленные КП.",
      "Никакого разрыва между каналами — AI отвечает мгновенно, а сложный диалог в 1 клик переходит менеджеру.",
      "Автоматический контроль 100% чатов и звонков вместо выборочной проверки на планёрках.",
      "Подключается как вместо старой CRM, так и поверх ваших amoCRM / Битрикс24.",
    ],
    launchSteps: [
      "Разбираем вашу воронку, прайс, скрипты и каналы входящих заявок.",
      "Настраиваем CRM, базу знаний AI-продавца, сценарий обзвона и шаблоны КП.",
      "Подключаем контроль переписок, аудит звонков и алерты РОПу в Telegram.",
      "Проводим тест на реальных сценариях, обучаем команду и выводим в работу.",
    ],
    requirements: [
      "Этапы воронки продаж и список менеджеров",
      "Доступы к мессенджерам (WhatsApp / Wazzup, Instagram, Telegram) и прайс-лист",
      "SIP-транк или LiveKit Cloud для исходящего AI-обзвона (если включаем сразу)",
      "Telegram Chat ID руководителя для сводок и алертов",
    ],
    featured: true,
  },
  {
    id: "marketing-growth",
    title: "Реклама, аналитика и контент",
    badge: "Рост заявок",
    subtitle: "Управление Meta Ads, сквозная окупаемость и регулярный контент в соцсетях.",
    description:
      "Связка для маркетинга, где контент и таргет работают на реальные деньги в кассе: пульт рекламы показывает ROI по кампаниям, Meta CAPI обучает алгоритм на квалифицированных лидах и продажах, а AI-контент-завод и автопостинг поддерживают стабильные публикации.",
    iconId: "ads",
    setupTime: "2–3 дня",
    forWhom:
      "Бизнесу с активной рекламой в Meta Ads и собственникам, которые хотят видеть точную окупаемость и не зависеть от ручного постинга.",
    outcome:
      "Реклама оптимизируется под реальные продажи, каждый вложенный тенге прозрачен до сделки, а соцсети выходят по календарю без сбоев.",
    serviceIds: [
      "ads-control",
      "meta-capi-analytics",
      "ai-content-factory",
      "autoposting",
    ],
    highlights: [
      "От показа до оплаты: связка кликов, заявок (ctwa_clid / ad_id) и закрытых сделок.",
      "Передача квалифицированных лидов и покупок обратно в Meta CAPI с дедупликацией.",
      "Единый календарь публикаций сразу в Telegram, Instagram, Threads, Facebook и YouTube.",
      "Автоматическая генерация черновиков постов и сводок по эффективности кампаний.",
    ],
    launchSteps: [
      "Подключаем рекламный кабинет Meta Ads, Dataset/Pixel и текущие источники лидов.",
      "Связываем этапы продаж с событиями Meta CAPI и проверяем сквозную атрибуцию.",
      "Подключаем соцсети в кабинет автопостинга и настраиваем стиль AI-контента.",
      "Запускаем первый цикл отчётов, публикаций и сверки окупаемости.",
    ],
    requirements: [
      "Доступ к рекламному кабинету Meta Ads и Dataset / Pixel ID",
      "Канал Telegram, Instagram/Threads/Facebook/YouTube для автопостинга",
      "Примеры ваших постов и описание целевой аудитории",
    ],
  },
  {
    id: "team-control",
    title: "Управление командой и контроль",
    badge: "Порядок в задачах",
    subtitle: "Задачи из чатов, ритм планёрок, разбор встреч и личный AI-помощник владельца.",
    description:
      "Контур для руководителя и команды без лишних разделов продаж: бот собирает поручения прямо из рабочих Telegram-чатов и следит за сроками, AI-ассистент держит обещания и договорённости, а локальная расшифровка превращает встречи и голосовые в резюме и список задач.",
    iconId: "team",
    setupTime: "1–2 дня",
    forWhom:
      "Собственникам и руководителям, которым нужно навести порядок в задачах, сроках и итогах планёрок без микроменеджмента.",
    outcome:
      "Поручения не теряются в переписках, у каждой встречи есть готовое резюме и ответственные, а руководитель видит реальный ритм команды.",
    serviceIds: [
      "team-telegram-tracker",
      "executive-team-pro",
      "ai-audio-analysis",
    ],
    highlights: [
      "Постановка задач прямо из рабочего чата через /task или @упоминание с подтверждением кнопкой.",
      "Утренний опрос команды, автоматические напоминания по дедлайнам и эскалация просрочек.",
      "Личный контур собственника: обещания, долги в ₸ и черновики ответов в вашем стиле.",
      "Локальная расшифровка аудио и встреч (RU / KK) с мгновенным выделением задач и решений.",
    ],
    launchSteps: [
      "Создаём и подключаем Telegram-бота к рабочему чату и чату руководителя.",
      "Настраиваем расписание утренних опросов, дедлайнов и сводок Пн/Пт.",
      "Включаем кабинет анализа аудио и при необходимости подключаем личный контур Telegram Business.",
      "Проводим короткий брифинг с командой и фиксируем первый недельный цикл.",
    ],
    requirements: [
      "Токен Telegram-бота из @BotFather и ID рабочего чата команды",
      "Список участников команды и их @username",
      "Telegram Premium для личного контура Telegram Business (по желанию)",
    ],
  },
  {
    id: "full-ecosystem",
    title: "Полная экосистема maydi",
    badge: "Максимум контроля",
    subtitle: "Продажи, маркетинг, контент, репутация и команда в едином контуре.",
    description:
      "Максимальный комплект всех ключевых продуктов maydi, работающих на одной базе данных: от первого касания в рекламе и соцсетях до закрытой сделки, отзыва на картах, повторного анализа звонков и контроля задач внутри команды.",
    iconId: "business-automation-hub",
    setupTime: "4–7 дней",
    forWhom:
      "Растущим компаниям и сетям, которые хотят заменить разрозненные сервисы единой системой с общими данными и полным контролем.",
    outcome:
      "Единое окно управления всем бизнесом: маркетинг, продажи, репутация и команда видят общую картину в реальном времени.",
    serviceIds: [
      "crm-attribution",
      "ai-seller",
      "ai-voice-sales",
      "sales-ai-audit",
      "sales-call-audit",
      "ai-reputation",
      "kp-generator",
      "ads-control",
      "meta-capi-analytics",
      "ai-content-factory",
      "autoposting",
      "team-telegram-tracker",
      "ai-audio-analysis",
    ],
    highlights: [
      "Полная сквозная цепочка: реклама → заявка → AI-диалог/звонок → сделка → отзыв → CAPI.",
      "Общие данные на вашем выделенном сервере без ежемесячных лимитов на число сделок.",
      "Все кабинеты (продажи, реклама, автопостинг, аудио, репутация и команда) связаны между собой.",
      "Поэтапный запуск с обучением сотрудников и сопровождением первых недель работы.",
    ],
    launchSteps: [
      "Проводим аудит текущих процессов и фиксируем порядок поэтапного запуска (продажи → реклама → контент → команда).",
      "Разворачиваем выделенный контур и подключаем каналы, Meta Ads, соцсети и Telegram-ботов.",
      "Настраиваем AI-продавца, обзвон, аудит, репутацию, КП и сквозную аналитику на единой базе.",
      "Обучаем руководителей и менеджеров, передаём регламенты и проверяем первые реальные циклы.",
    ],
    requirements: [
      "Координатор со стороны компании для передачи доступов по готовому чек-листу",
      "Доступы к Meta Ads, соцсетям, мессенджерам, ссылкам на 2ГИС / Google Maps",
      "Материалы о продуктах: прайс, скрипты, этапы воронки и состав команды",
    ],
  },
];

export function getCatalogBundleById(id: string): CatalogBundle | undefined {
  return CATALOG_BUNDLES.find((bundle) => bundle.id === id);
}

export function getBundleServices(bundle: CatalogBundle): ServiceCatalogItem[] {
  const byId = new Map(SERVICE_CATALOG.map((item) => [item.id, item]));
  const result: ServiceCatalogItem[] = [];
  for (const id of bundle.serviceIds) {
    const item = byId.get(id);
    if (item) result.push(item);
  }
  return result;
}

export function getBundleIntegrations(bundle: CatalogBundle): CatalogIntegration[] {
  const ids = new Set<IntegrationId>();
  for (const serviceId of bundle.serviceIds) {
    for (const integrationId of getServiceIntegrationIds(serviceId)) {
      ids.add(integrationId);
    }
  }
  return CATALOG_INTEGRATIONS.filter((integration) => ids.has(integration.id));
}

export function formatServicesCountRu(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} сервисов`;
  if (mod10 === 1) return `${count} сервис`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} сервиса`;
  return `${count} сервисов`;
}
