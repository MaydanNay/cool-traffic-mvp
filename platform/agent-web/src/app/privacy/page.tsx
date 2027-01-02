import type { Metadata } from "next";
import { headers } from "next/headers";
import { LegalDoc, resolveLegalBrand } from "@/components/LegalDoc";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const legal = resolveLegalBrand((await headers()).get("host"));
  return {
    title: `Политика конфиденциальности — ${legal.product}`,
    description: `Как ${legal.operator} обрабатывает данные пользователей в сервисах платформы (Instagram, Threads, WhatsApp, Telegram, Meta Ads/CAPI).`,
  };
}

export default async function PrivacyPage() {
  const legal = resolveLegalBrand((await headers()).get("host"));
  const deleteSubject = encodeURIComponent(`Удаление данных ${legal.product}`);

  return (
    <LegalDoc
      href="/privacy"
      title="Политика конфиденциальности"
      updatedAt="31 декабря 2026 г."
      headerLabel={legal.headerLabel}
      email={legal.email}
    >
      <p>
        Настоящая Политика описывает, как {legal.operator} («мы», «сервис») обрабатывает
        персональные и связанные данные при работе платформы {legal.product} (
        <a href={legal.origin}>{legal.hostLabel}</a>
        ), включая AI-менеджера, сервис автопостинга, аналитику Meta Ads / CAPI и обмен
        сообщениями через Instagram, Threads, WhatsApp, Telegram и связанные каналы Meta /
        мессенджеров.
      </p>

      <h2>1. Оператор данных</h2>
      <p>
        Оператор: {legal.operator}. Связь:{" "}
        <a href={`mailto:${legal.email}`}>{legal.email}</a>.
      </p>

      <h2>2. Какие данные мы обрабатываем</h2>
      <ul>
        <li>
          Идентификаторы в мессенджерах и соцсетях (например Instagram-scoped ID, Threads ID,
          Telegram chat id, номер WhatsApp), имя / username / аватар, если платформа их передаёт.
        </li>
        <li>
          Содержание переписки с AI-менеджером и оператором (текст, вложения, метаданные
          сообщений), а также черновики и публикации подключённых каналов.
        </li>
        <li>
          Технические данные вебхуков, аналитики рекламы и API (время события, id сообщения,
          статус доставки), необходимые для работы сервиса.
        </li>
        <li>
          Данные учётных записей администраторов и сотрудников консоли {legal.product}{" "}
          (email / логин сессии) — только для уполномоченных пользователей.
        </li>
      </ul>

      <h2>3. Цели обработки</h2>
      <ul>
        <li>Ответ на обращения пользователей через AI-менеджера и передача диалога оператору.</li>
        <li>Публикация контента по расписанию в подключённых пользователем соцсетях.</li>
        <li>Аналитика эффективности рекламы и передача конверсий в Meta Conversions API.</li>
        <li>
          Безопасность, предотвращение злоупотреблений и соблюдение требований платформ (Meta,
          Telegram и др.).
        </li>
      </ul>

      <h2>4. Правовые основания</h2>
      <p>
        Обработка выполняется для исполнения запроса пользователя (обращение в Direct / чат или
        подключение аккаунта), законных интересов оператора по оказанию услуг и исполнения
        обязательств перед платформами-провайдерами API.
      </p>

      <h2>5. Передача третьим лицам</h2>
      <ul>
        <li>
          <strong>Meta Platforms</strong> (Instagram, Threads, WhatsApp, Meta Ads / CAPI) —
          доставка и получение сообщений, публикация контента и передача событий по API и
          вебхукам.
        </li>
        <li>
          <strong>Telegram</strong> — при использовании Telegram-бота и автопостинга в каналы.
        </li>
        <li>
          <strong>Провайдеры LLM</strong> (например OpenAI, Anthropic) — для генерации ответов
          AI и разбора обращений; передаётся только текст в объёме, нужном для задачи.
        </li>
        <li>
          Хостинг и инфраструктура (серверы, БД), на которых размещён сервис {legal.product}.
        </li>
      </ul>
      <p>Мы не продаём персональные данные пользователей.</p>

      <h2>6. Хранение</h2>
      <p>
        История диалогов, публикаций и настроек подключённых каналов хранится в базе{" "}
        {legal.product}, пока она нужна для работы сервиса, поддержки и внутренних операций, либо
        до удаления по запросу пользователя (см.{" "}
        <a href="/data-deletion">инструкцию по удалению данных</a>
        ). Технические логи могут храниться ограниченный срок для диагностики.
      </p>

      <h2>7. Права пользователя</h2>
      <p>
        Вы можете запросить доступ, уточнение или удаление данных переписки и подключённых
        аккаунтов, написав на <a href={`mailto:${legal.email}`}>{legal.email}</a> или выполнив
        шаги ниже. Также вы можете отозвать доступ приложения в настройках Instagram, Threads,
        Facebook или ограничить сообщения в Telegram.
      </p>

      <h2 id="data-deletion">8. Удаление данных (Data deletion)</h2>
      <p>
        Чтобы удалить данные переписки и подключённых аккаунтов в {legal.product}, отправьте
        запрос на{" "}
        <a href={`mailto:${legal.email}?subject=${deleteSubject}`}>{legal.email}</a> с темой
        «Удаление данных {legal.product}». Укажите канал (Instagram / Threads / WhatsApp /
        Telegram), username и примерную дату переписки. Мы обработаем запрос в разумный срок
        (обычно до 30 дней). Подробная инструкция:{" "}
        <a href="/data-deletion">{legal.origin}/data-deletion</a>.
      </p>

      <h2>9. Дети</h2>
      <p>
        Сервис не предназначен для детей младше 13 лет (или иного возраста, установленного законом
        вашей страны). Если вы считаете, что мы получили данные ребёнка, свяжитесь с нами для
        удаления.
      </p>

      <h2>10. Изменения</h2>
      <p>
        Мы можем обновлять Политику. Актуальная версия всегда доступна по адресу{" "}
        <a href={`${legal.origin}/privacy`}>{legal.origin}/privacy</a>.
      </p>
    </LegalDoc>
  );
}
