import type { ReactNode } from "react";

export type ChannelId = "telegram" | "instagram" | "threads" | "whatsapp" | "wazzup";
export type ChannelFlag =
  "salesEnabled" | "instagramEnabled" | "threadsEnabled" | "whatsappEnabled" | "wazzupEnabled";

export type ChannelField = {
  key: string;
  /** Имя поля в ответе сервера: по нему видно, сохранено ли значение */
  env: string;
  label: string;
  secret?: boolean;
};

export type Channel = {
  id: ChannelId;
  title: string;
  flag: ChannelFlag;
  fields: ChannelField[];
  guide?: { need: string[]; steps: ReactNode[]; note: ReactNode };
};

const MetaApps = () => (
  <a href="https://developers.facebook.com/apps/" target="_blank" rel="noreferrer">
    developers.facebook.com/apps
  </a>
);

export const CHANNELS: Channel[] = [
  {
    id: "telegram",
    title: "Telegram",
    flag: "salesEnabled",
    fields: [{ key: "botToken", env: "CLIENT_BOT_TOKEN", label: "Токен бота (Bot Token)", secret: true }],
    guide: {
      need: ["Аккаунт в Telegram"],
      steps: [
        <>
          Откройте{" "}
          <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">
            @BotFather
          </a>{" "}
          и отправьте <code>/newbot</code>.
        </>,
        <>
          Задайте имя бота и адрес, который заканчивается на <code>bot</code>.
        </>,
        <>
          BotFather пришлёт токен вида <code>123456:AAF…</code>. Вставьте его в поле и сохраните.
        </>,
        <>Включите канал Telegram и поправьте приветствие, если нужно.</>,
        <>
          Перезапустите на сервере сервис <code>bot-client</code>, чтобы бот подхватил новый токен.
        </>,
        <>
          Напишите боту <code>/start</code>: придёт приветствие, дальше отвечает AI. Переписка видна в
          «Диалогах».
        </>,
      ],
      note: "Токен это секрет: не публикуйте его и никому не пересылайте.",
    },
  },
  {
    id: "instagram",
    title: "Instagram",
    flag: "instagramEnabled",
    fields: [
      { key: "appId", env: "INSTAGRAM_APP_ID", label: "Meta App ID" },
      { key: "appSecret", env: "INSTAGRAM_APP_SECRET", label: "Meta App Secret", secret: true },
      { key: "pageId", env: "INSTAGRAM_PAGE_ID", label: "Facebook Page ID или IGSID" },
      {
        key: "pageAccessToken",
        env: "INSTAGRAM_PAGE_ACCESS_TOKEN",
        label: "Page Access Token",
        secret: true,
      },
      {
        key: "businessAccountId",
        env: "INSTAGRAM_BUSINESS_ACCOUNT_ID",
        label: "Instagram Business Account ID",
      },
      { key: "verifyToken", env: "INSTAGRAM_VERIFY_TOKEN", label: "Webhook Verify Token", secret: true },
      { key: "apiVersion", env: "INSTAGRAM_API_VERSION", label: "Версия Graph API (необязательно)" },
    ],
    guide: {
      need: [
        "Instagram с типом Business или Creator",
        "Страница Facebook, привязанная к этому Instagram",
        "Приложение в Meta for Developers",
      ],
      steps: [
        <>
          Откройте <MetaApps /> и создайте приложение типа Business.
        </>,
        <>
          В настройках приложения скопируйте <b>App ID</b> и <b>App Secret</b>.
        </>,
        <>
          Добавьте продукт <b>Instagram</b> и привяжите аккаунт через страницу Facebook.
        </>,
        <>
          Получите <b>Page Access Token</b> с правами <code>instagram_manage_messages</code>,{" "}
          <code>instagram_manage_comments</code>, <code>pages_messaging</code>.
        </>,
        <>
          <b>Page ID</b> покажет запрос <code>/me?fields=id,name</code> с токеном страницы.
        </>,
        <>
          <b>Business Account ID</b> покажет запрос{" "}
          <code>{"/{page-id}?fields=instagram_business_account"}</code>.
        </>,
        <>
          Придумайте <b>Verify Token</b>: любая секретная строка.
        </>,
        <>
          В Meta откройте Webhooks, вставьте адрес вебхука и тот же Verify Token. Подпишитесь на{" "}
          <b>messages</b>, а для комментариев ещё на <b>comments</b> и <b>live_comments</b>.
        </>,
        <>Сохраните данные здесь и включите канал. Напишите в Direct: диалог появится в «Диалогах».</>,
      ],
      note: "Чтобы бот отвечал всем клиентам, приложение Meta обычно переводят в режим Live и проходят App Review.",
    },
  },
  {
    id: "threads",
    title: "Threads",
    flag: "threadsEnabled",
    fields: [
      { key: "appId", env: "THREADS_APP_ID", label: "Threads App ID" },
      { key: "appSecret", env: "THREADS_APP_SECRET", label: "Threads App Secret", secret: true },
      { key: "accessToken", env: "THREADS_ACCESS_TOKEN", label: "Threads Access Token", secret: true },
      { key: "threadsUserId", env: "THREADS_USER_ID", label: "Threads User ID" },
      { key: "verifyToken", env: "THREADS_VERIFY_TOKEN", label: "Webhook Verify Token", secret: true },
      { key: "apiVersion", env: "THREADS_API_VERSION", label: "Версия API (необязательно)" },
    ],
    guide: {
      need: ["Аккаунт Threads, связанный с Instagram", "Приложение в Meta for Developers"],
      steps: [
        <>
          Откройте <MetaApps />, создайте приложение и добавьте продукт <b>Threads API</b>.
        </>,
        <>
          Скопируйте <b>Threads App ID</b> и <b>Threads App Secret</b>.
        </>,
        <>
          Получите долгоживущий <b>Access Token</b> с правами <code>threads_basic</code>,{" "}
          <code>threads_content_publish</code>, <code>threads_manage_replies</code>,{" "}
          <code>threads_read_replies</code>.
        </>,
        <>
          <b>User ID</b> покажет запрос <code>/me?fields=id,username</code> с этим токеном.
        </>,
        <>
          Придумайте <b>Verify Token</b>: любая секретная строка.
        </>,
        <>
          В Meta откройте Webhooks → Threads, вставьте адрес вебхука и тот же Verify Token. Подпишитесь на{" "}
          <b>replies</b> и <b>mentions</b>.
        </>,
        <>Сохраните данные здесь и включите канал. Ответ на пост или упоминание появится в «Диалогах».</>,
      ],
      note: "Чтобы бот отвечал всем, приложение Meta обычно переводят в режим Live и проходят App Review.",
    },
  },
  {
    id: "whatsapp",
    title: "WhatsApp",
    flag: "whatsappEnabled",
    fields: [
      { key: "appSecret", env: "WHATSAPP_APP_SECRET", label: "Meta App Secret", secret: true },
      { key: "accessToken", env: "WHATSAPP_ACCESS_TOKEN", label: "WhatsApp Access Token", secret: true },
      { key: "phoneNumberId", env: "WHATSAPP_PHONE_NUMBER_ID", label: "Phone Number ID" },
      {
        key: "businessAccountId",
        env: "WHATSAPP_BUSINESS_ACCOUNT_ID",
        label: "WhatsApp Business Account ID",
      },
      { key: "verifyToken", env: "WHATSAPP_VERIFY_TOKEN", label: "Webhook Verify Token", secret: true },
      { key: "apiVersion", env: "WHATSAPP_API_VERSION", label: "Версия Graph API (необязательно)" },
    ],
    guide: {
      need: [
        "WhatsApp Business Account в Meta Business Suite",
        "Номер, подключённый к Cloud API",
        "Приложение в Meta for Developers",
      ],
      steps: [
        <>
          Откройте <MetaApps />, ваше приложение, продукт <b>WhatsApp</b>, раздел API Setup.
        </>,
        <>
          Скопируйте <b>App Secret</b> из настроек приложения.
        </>,
        <>
          В API Setup возьмите <b>Access Token</b>, <b>Phone Number ID</b> и <b>Business Account ID</b>.
        </>,
        <>Нажмите здесь «Создать Verify Token» и скопируйте его: он показывается один раз.</>,
        <>
          В WhatsApp → Configuration → Webhook вставьте адрес вебхука и Verify Token, подпишитесь на{" "}
          <b>messages</b>.
        </>,
        <>Сохраните данные и включите канал. Напишите на бизнес-номер: диалог появится в «Диалогах».</>,
      ],
      note: "Временный токен из API Setup быстро перестаёт работать. Для постоянной работы создайте System User token в Business Manager.",
    },
  },
  { id: "wazzup", title: "Wazzup24", flag: "wazzupEnabled", fields: [] },
];
