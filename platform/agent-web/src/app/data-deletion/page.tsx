import type { Metadata } from "next";
import { headers } from "next/headers";
import { LegalDoc, resolveLegalBrand } from "@/components/LegalDoc";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const legal = resolveLegalBrand((await headers()).get("host"));
  return {
    title: `Удаление данных пользователей — ${legal.product}`,
    description: `Как запросить удаление данных переписки и подключённых аккаунтов в ${legal.product}.`,
  };
}

export default async function DataDeletionPage() {
  const legal = resolveLegalBrand((await headers()).get("host"));
  const deleteSubject = encodeURIComponent(`Удаление данных ${legal.product}`);

  return (
    <LegalDoc
      href="/data-deletion"
      title="Удаление данных пользователей"
      updatedAt="31 декабря 2026 г."
      headerLabel={legal.headerLabel}
      email={legal.email}
    >
      <p>
        Если вы переписывались с AI-менеджером {legal.operator} (Instagram Direct, WhatsApp,
        Telegram и др.) или подключали аккаунт соцсетей (Instagram, Threads) и хотите удалить
        связанные с вами данные, выполните шаги ниже. Эта страница также используется как URL
        инструкций по удалению данных для приложений Meta.
      </p>

      <h2>1. Что может быть удалено</h2>
      <ul>
        <li>История сообщений в консоли {legal.product}, связанная с вашим диалогом.</li>
        <li>Отображаемое имя / username и идентификаторы канала в карточке диалога.</li>
        <li>Связанные вложения, сохранённые в рамках этой переписки (если есть).</li>
        <li>Токены доступа и настройки подключённых аккаунтов соцсетей и черновиков публикаций.</li>
      </ul>
      <p>
        Технические логи безопасности и данные, которые мы обязаны хранить по закону, могут
        сохраняться ограниченный срок в обезличенном или агрегированном виде.
      </p>

      <h2>2. Как запросить удаление</h2>
      <ol>
        <li>
          Напишите на{" "}
          <a href={`mailto:${legal.email}?subject=${deleteSubject}`}>{legal.email}</a> с темой
          «Удаление данных {legal.product}».
        </li>
        <li>
          Укажите канал (Instagram / Threads / WhatsApp / Telegram / другой), ваш username или
          ссылку на профиль и примерную дату переписки или подключения.
        </li>
        <li>
          По возможности приложите скрин диалога или id сообщения — так мы быстрее найдём нужную
          запись.
        </li>
      </ol>

      <h2>3. Срок</h2>
      <p>
        Мы подтверждаем запрос в разумный срок (обычно до 30 дней) и удаляем либо анонимизируем
        найденные данные диалога и подключений в {legal.product}, если нет законных оснований для
        более длительного хранения.
      </p>

      <h2>4. Удаление через Instagram / Threads / Meta</h2>
      <p>
        Вы также можете отозвать доступ приложения или удалить переписку в настройках Instagram,
        Threads и Facebook. Это не всегда автоматически удаляет копию диалога у нас — для полного
        удаления из {legal.product} используйте email-запрос выше.
      </p>

      <h2>5. Контакт</h2>
      <p>
        <a href={`mailto:${legal.email}`}>{legal.email}</a>
        <br />
        Политика конфиденциальности: <a href="/privacy">{legal.origin}/privacy</a>
      </p>
    </LegalDoc>
  );
}
