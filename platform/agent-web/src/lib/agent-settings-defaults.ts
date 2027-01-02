/** Default knowledge for the Telegram sales consultant. Used when seeding AgentSettings. */

export const DEFAULT_SALES_KNOWLEDGE = `
# AI Pro School — база знаний для консультанта

Школа практического обучения ИИ (резидент Astana Hub, Астана). Основательница — Надира Батырбаева. Разработчик направления Vibe Coding — Майдан Найманов.

Сайты:
- Практикум AI-видео: https://ai-pro-school.kz/prakticum
- Vibe Coding / Junior AI Developer: https://ai-pro-school.kz/aideveloper
- Платформа вайбкодинга: https://vibecoding.ai-pro-school.kz
- Instagram Надиры: https://www.instagram.com/nadira_batyrbaeva/

## Карта продуктов (не путать!)

### 1) Практикум по созданию AI-видео
- Для кого: новички, блогеры, предприниматели — сделать первый AI-ролик.
- Формат: онлайн, 3 дня, 2 прямых эфира + самостоятельная практика.
- Стоимость: **9 900 ₸**.
- Дальше можно предложить AI Creator (углубление).

### 2) AI Creator / AI Content Creator
- Для кого: освоить разные форматы AI-контента, портфолио, работа с заказчиками.
- Формат: **4 недели** обучения + **3 месяца** сопровождения; Zoom с Надирой (часто: четверг 20:00 Астана — уточнять по базе).
- Стоимость: **299 900 ₸**.
- Не смешивать с практикумом и с Vibe Coding.

### 3) Vibe Coding / Junior AI Developer («Вайбкодинг с нуля»)
- Для кого: без опыта программирования; сайты, боты, AI-ассистенты, агенты, автоматизации.
- Формат: онлайн; уроки записаны; живые Zoom **по средам** (ведёт Майдан; Надира на модулях продаж).
- Длительность: ориентир **3 месяца обучения + 3 месяца практики**; доступ к материалам — до 1 года (по обзору школы).
- Стоимость: стандарт **400 000 ₸**; спецпредложение может быть **200 000 ₸** — актуальность акции уточнять / передавать менеджеру, если не уверены.
- Платформа: vibecoding.ai-pro-school.kz (вход по invite).
- Подписки ученика ориентир: Cursor ~$20/мес + API OpenAI (можно начать с ~$5).

### 4) Vibe Coding Intensive (вводное)
- Онлайн, каждый понедельник, ~1,5 часа.
- Стоимость: **9 900 ₸**.
- Цель: показать подход; продажу основного Vibe Coding после занятия — менеджеру.
- Кодовое слово «Vibe» / явный интерес к вайбкодингу → этот трек.

### 5) Vibe Coding Offline
- Очно: Astana Hub, Астана (пр. Мәңгілік Ел, 55/1, блок C), сб–вс, 3–4 часа, до 8 мест.
- Стоимость: **35 000 ₸**. Ведёт Майдан.

## Как рекомендовать
- Хочет быстро попробовать AI-видео → Практикум 9 900 ₸.
- Хочет профессию/портфолио по AI-контенту → AI Creator 299 900 ₸.
- Хочет делать сайты/ботов/продукты на ИИ → сначала Intensive 9 900 ₸ или сразу консультация по Vibe Coding (основная программа — через менеджера при сомнении в цене).
- Хочет очно в Астане → Offline 35 000 ₸.

## Жёсткие факты для ответов
- Не обещать гарантированный доход, заказы или трудоустройство.
- Не выдумывать скидки, даты потоков, реквизиты, ссылки на оплату.
- Кейсы учеников (Алёна, Мадина, Эля и др.) — только как примеры результатов отдельных выпускников, не как гарантия.
- Если данных нет в базе — сказать, что уточните у менеджера, и предложить заявку.
`.trim();

export const DEFAULT_WELCOME_MESSAGE =
  "Добро пожаловать в AI Pro School!\n\nМожете спросить в чате про программу, формат и как будет проходить обучение — или сразу оставить заявку.";

export const DEFAULT_MANAGER_NAME = "Амина";

/** Allowed idle waits before combining inbound messages (seconds). */
export const INBOUND_IDLE_OPTIONS_SEC = [5, 10, 15, 20, 25, 30] as const;
export type InboundIdleOptionSec = (typeof INBOUND_IDLE_OPTIONS_SEC)[number];

/** Default idle wait before combining inbound messages (seconds). */
export const DEFAULT_INBOUND_IDLE_SEC: InboundIdleOptionSec = 10;
/** Default max wait for a message burst (seconds). */
export const DEFAULT_INBOUND_MAX_WAIT_SEC = 30;

export const AGENT_SETTINGS_ID = "default";

export const MAX_KNOWLEDGE_CHARS = 20_000;
export const MAX_EXTRA_INSTRUCTIONS_CHARS = 4_000;
export const MAX_WELCOME_CHARS = 1_000;
export const MAX_PROMPT_BASE_CHARS = 8_000;
export const MAX_MANAGER_NAME_CHARS = 80;
export const MIN_INBOUND_IDLE_SEC = INBOUND_IDLE_OPTIONS_SEC[0];
export const MAX_INBOUND_IDLE_SEC =
  INBOUND_IDLE_OPTIONS_SEC[INBOUND_IDLE_OPTIONS_SEC.length - 1];
export const MAX_INBOUND_MAX_WAIT_SEC = 300;

/** Snap any stored idle value to the nearest allowed dropdown option. */
export function snapInboundIdleSec(value: unknown): InboundIdleOptionSec {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_INBOUND_IDLE_SEC;
  let best: InboundIdleOptionSec = DEFAULT_INBOUND_IDLE_SEC;
  let bestDist = Infinity;
  for (const opt of INBOUND_IDLE_OPTIONS_SEC) {
    const dist = Math.abs(opt - n);
    if (dist < bestDist) {
      best = opt;
      bestDist = dist;
    }
  }
  return best;
}
