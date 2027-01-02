/**
 * Изоморфная библиотека скриптов продаж, отработки возражений, цепочки дожима
 * и калькулятора упущенной выручки (ROI) для отдела продаж maydi.
 *
 * Не импортирует Node-модули, поэтому безопасно используется в клиентских компонентах.
 */

export type ScriptCategory =
  | "first_touch"
  | "qualification"
  | "objections"
  | "followup"
  | "closing";

export type ScriptTone = "business" | "friendly" | "short";

export type ScriptProductFocus =
  | "ai_seller"
  | "crm_audit"
  | "meta_capi"
  | "full_maydi"
  | "corp_ai"
  | "automation_hub"
  | "marketplace"
  | "bi_erp_docs";

export type NichePreset = {
  id: string;
  label: string;
  nicheText: string;
  keywords: string[];
  defaultLeadsPerDay: number;
  defaultAvgCheckKzt: number;
  defaultLostPct: number;
  defaultConversionPct: number;
  painHook: string;
};

export type RoiInput = {
  leadsPerDay: number;
  avgCheckKzt: number;
  lostPct: number;
  conversionPct: number;
};

export type RoiEstimate = {
  monthlyLeads: number;
  lostLeadsPerMonth: number;
  lostDealsPerMonth: number;
  lostRevenuePerMonthKzt: number;
  lostRevenueFormatted: string;
};

export type SalesScriptContext = {
  clientName?: string;
  companyName?: string;
  niche?: string;
  productFocus: ScriptProductFocus;
  tone: ScriptTone;
  priceText?: string;
  managerName?: string;
  catalogUrl?: string;
  roi: RoiInput;
};

export type RenderedScript = {
  id: string;
  category: ScriptCategory;
  categoryLabel: string;
  title: string;
  whenToUse: string;
  tags: string[];
  text: string;
};

export const SCRIPT_CATEGORIES: Array<{
  id: ScriptCategory;
  label: string;
}> = [
  { id: "first_touch", label: "Первое касание" },
  { id: "qualification", label: "Квалификация" },
  { id: "objections", label: "Возражения" },
  { id: "followup", label: "Дожим после КП" },
  { id: "closing", label: "Закрытие" },
];

export const SCRIPT_PRODUCTS: Array<{
  id: ScriptProductFocus;
  label: string;
  shortTitle: string;
  valueLine: string;
  setupTime: string;
}> = [
  {
    id: "ai_seller",
    label: "AI-продавец 24/7",
    shortTitle: "AI-продавец maydi",
    valueLine:
      "отвечает клиентам в WhatsApp и Instagram за 5 секунд 24/7, квалифицирует заявку и передаёт горячего лида в CRM",
    setupTime: "1–2 дня",
  },
  {
    id: "crm_audit",
    label: "CRM + ИИ-аудит",
    shortTitle: "CRM и ИИ-аудит отдела продаж maydi",
    valueLine:
      "фиксирует каждую заявку в воронке, автоматически разбирает переписки менеджеров и подсвечивает, где теряются продажи",
    setupTime: "1–2 дня",
  },
  {
    id: "meta_capi",
    label: "Meta CAPI + аналитика",
    shortTitle: "Сквозная аналитика и Meta CAPI maydi",
    valueLine:
      "связывает расходы на рекламу с реальными продажами в ₸ и передаёт конверсии обратно в Meta для оптимизации трафика",
    setupTime: "1–3 дня",
  },
  {
    id: "full_maydi",
    label: "Полный контур",
    shortTitle: "Единый контур продаж и аналитики maydi",
    valueLine:
      "объединяет AI-продавца 24/7, CRM, ИИ-аудит менеджеров и сквозную аналитику рекламы до денег в кассе",
    setupTime: "2–3 дня",
  },
  {
    id: "corp_ai",
    label: "Корпоративный ИИ",
    shortTitle: "Корпоративный AI-ассистент и база знаний maydi",
    valueLine:
      "разворачивается на выделенном сервере компании и даёт сотрудникам точные ответы по регламентам, прайсам и договорам без утечек данных",
    setupTime: "1–2 дня",
  },
  {
    id: "automation_hub",
    label: "Автоматизация процессов",
    shortTitle: "Контур автоматизации бизнес-процессов maydi",
    valueLine:
      "связывает CRM, почту, таблицы, 1С и мессенджеры в единые сценарии с AI-разбором входящих заявок и уведомлениями без ручной рутины",
    setupTime: "2–4 дня",
  },
  {
    id: "marketplace",
    label: "Магазин / Маркетплейс",
    shortTitle: "Собственный интернет-магазин / B2B-маркетплейс maydi",
    valueLine:
      "запускает брендированную витрину с кабинетами продавцов, заказами и связкой с AI-продавцом в WhatsApp без комиссии с оборота",
    setupTime: "5–10 дней",
  },
  {
    id: "bi_erp_docs",
    label: "BI / ERP / Документы",
    shortTitle: "Управленческий BI, документооборот и учёт maydi",
    valueLine:
      "собирает деньги, склад, продажи, договоры и KPI команды на одном наглядном экране без оплаты за каждое новое рабочее место",
    setupTime: "2–7 дней",
  },
];

export const SCRIPT_TONES: Array<{
  id: ScriptTone;
  label: string;
}> = [
  { id: "business", label: "Деловой" },
  { id: "friendly", label: "Дружелюбный" },
  { id: "short", label: "Короткий" },
];

export const NICHE_PRESETS: NichePreset[] = [
  {
    id: "clinic",
    label: "Клиника / стоматология",
    nicheText: "клиники и стоматологии",
    keywords: ["клиник", "стоматолог", "медцентр", "врач"],
    defaultLeadsPerDay: 25,
    defaultAvgCheckKzt: 45000,
    defaultLostPct: 22,
    defaultConversionPct: 18,
    painHook: "пациенты пишут вечером или в обед и уходят к тем, кто ответил первым",
  },
  {
    id: "beauty",
    label: "Салон красоты / студия",
    nicheText: "салоны красоты и студии",
    keywords: ["салон", "красот", "студи", "барбер", "косметолог"],
    defaultLeadsPerDay: 20,
    defaultAvgCheckKzt: 18000,
    defaultLostPct: 25,
    defaultConversionPct: 28,
    painHook: "администраторы не успевают отвечать в Direct и WhatsApp между записями",
  },
  {
    id: "edtech",
    label: "Онлайн-школа / курсы",
    nicheText: "онлайн-школы и курсы",
    keywords: ["школ", "курс", "обучен", "онлайн-школ", "репетитор"],
    defaultLeadsPerDay: 35,
    defaultAvgCheckKzt: 120000,
    defaultLostPct: 20,
    defaultConversionPct: 12,
    painHook: "тёплые заявки остывают после первого сообщения без быстрого подхвата",
  },
  {
    id: "b2b",
    label: "B2B / услуги",
    nicheText: "B2B-компании и услуги",
    keywords: ["b2b", "услуг", "опт", "агентств", "производств"],
    defaultLeadsPerDay: 12,
    defaultAvgCheckKzt: 350000,
    defaultLostPct: 18,
    defaultConversionPct: 15,
    painHook: "менеджеры забывают про дожим после КП и не фиксируют причины отказов",
  },
  {
    id: "realestate",
    label: "Недвижимость / авто",
    nicheText: "недвижимость и автобизнес",
    keywords: ["недвиж", "застрой", "авто", "риелт", "квартир"],
    defaultLeadsPerDay: 18,
    defaultAvgCheckKzt: 650000,
    defaultLostPct: 20,
    defaultConversionPct: 8,
    painHook: "дорогие лиды с рекламы теряются без мгновенной квалификации и прозрачной воронки",
  },
  {
    id: "ecom",
    label: "Интернет-магазин / доставка",
    nicheText: "интернет-магазины и доставка",
    keywords: ["магазин", "доставк", "маркет", "товар", "e-com"],
    defaultLeadsPerDay: 40,
    defaultAvgCheckKzt: 22000,
    defaultLostPct: 24,
    defaultConversionPct: 22,
    painHook: "однотипные вопросы про наличие и доставку перегружают команду и тормозят оплаты",
  },
];

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Форматирует сумму в тенге с пробелами в качестве разделителей тысяч.
 */
export function formatKzt(value: number): string {
  const safe = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return `${safe.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ₸`;
}

/**
 * Рассчитывает оценку ежемесячных потерь заявок и выручки в ₸.
 */
export function calculateLossRoi(input: RoiInput): RoiEstimate {
  const leadsPerDay = clampNumber(input.leadsPerDay, 0, 5000);
  const avgCheckKzt = clampNumber(input.avgCheckKzt, 0, 50_000_000);
  const lostPct = clampNumber(input.lostPct, 0, 95);
  const conversionPct = clampNumber(input.conversionPct, 1, 100);

  const monthlyLeads = Math.round(leadsPerDay * 30);
  const lostLeadsPerMonth = Math.round((monthlyLeads * lostPct) / 100);
  const lostDealsPerMonth =
    Math.round(((lostLeadsPerMonth * conversionPct) / 100) * 10) / 10;
  const lostRevenuePerMonthKzt = Math.round(lostDealsPerMonth * avgCheckKzt);

  return {
    monthlyLeads,
    lostLeadsPerMonth,
    lostDealsPerMonth,
    lostRevenuePerMonthKzt,
    lostRevenueFormatted: formatKzt(lostRevenuePerMonthKzt),
  };
}

function getCategoryLabel(category: ScriptCategory): string {
  return (
    SCRIPT_CATEGORIES.find((item) => item.id === category)?.label || category
  );
}

function sanitizePlain(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/^#{1,6}\s*/gm, "")
    .trim();
}

function buildGreeting(name: string, tone: ScriptTone): string {
  if (tone === "friendly") {
    return name ? `Привет, ${name}!` : "Привет!";
  }
  if (tone === "short") {
    return name ? `${name}, здравствуйте!` : "Здравствуйте!";
  }
  return name ? `Здравствуйте, ${name}!` : "Здравствуйте!";
}

function buildSignoff(managerName: string, tone: ScriptTone): string {
  if (!managerName) return "";
  if (tone === "friendly") return `\nНа связи, ${managerName}.`;
  if (tone === "short") return `\n${managerName}, maydi`;
  return `\nС уважением, ${managerName}, команда maydi.`;
}

function formatLostDeals(deals: number): string {
  if (Number.isInteger(deals)) return String(deals);
  return deals.toFixed(1).replace(".", ",");
}

/**
 * Генерирует 15 готовых скриптов под выбранного клиента, продукт и тон,
 * а также готовую цепочку дожима (День 1 — День 3 — День 7).
 */
export function buildSalesScripts(ctx: SalesScriptContext): {
  roi: RoiEstimate;
  scripts: RenderedScript[];
  fullFollowupChain: string;
} {
  const roi = calculateLossRoi(ctx.roi);
  const product =
    SCRIPT_PRODUCTS.find((item) => item.id === ctx.productFocus) ||
    SCRIPT_PRODUCTS[0];
  const clientName = (ctx.clientName || "").trim();
  const companyName = (ctx.companyName || "").trim();
  const niche = (ctx.niche || "").trim();
  const priceText = (ctx.priceText || "").trim();
  const managerName = (ctx.managerName || "").trim();
  const catalogUrl = (ctx.catalogUrl || "").trim();
  const nicheLower = niche.toLowerCase();
  const matchedPreset = nicheLower
    ? NICHE_PRESETS.find((p) => p.nicheText.toLowerCase() === nicheLower) ||
      NICHE_PRESETS.find((p) =>
        p.keywords.some((kw) => nicheLower.includes(kw.toLowerCase()))
      )
    : undefined;

  const greet = buildGreeting(clientName, ctx.tone);
  const signoff = buildSignoff(managerName, ctx.tone);
  const companyRef = companyName ? ` для «${companyName}»` : "";
  const nicheRef = niche ? ` в нише «${niche}»` : "";
  const priceLine = priceText ? `Ориентир по стоимости — ${priceText}.` : "";
  const catalogLine = catalogUrl ? ` Подробнее по модулям: ${catalogUrl}` : "";
  const painRef =
    matchedPreset?.painHook ||
    "часть заявок теряется из-за медленных ответов вечером и отсутствия системного дожима";
  const roiSnippet =
    roi.lostRevenuePerMonthKzt > 0
      ? `около ${roi.lostRevenueFormatted} в месяц (~${roi.lostLeadsPerMonth} потерянных заявок и ${formatLostDeals(roi.lostDealsPerMonth)} недополученных продаж)`
      : "заметную часть выручки из-за медленных ответов и потери заявок";

  const tonePick = (parts: {
    business: string;
    friendly: string;
    short: string;
  }) => sanitizePlain(parts[ctx.tone]);

  const scripts: RenderedScript[] = [
    // --- ПЕРВОЕ КАСАНИЕ (2) ---
    {
      id: "first-inbound",
      category: "first_touch",
      categoryLabel: getCategoryLabel("first_touch"),
      title: "Ответ на входящую заявку",
      whenToUse: "В первые 2–5 минут после того, как клиент оставил заявку или написал в WhatsApp.",
      tags: ["входящая", "старт", "быстрый ответ"],
      text: tonePick({
        business: `${greet} Благодарю за обращение в maydi. Вы интересовались решением${companyRef}${nicheRef} — ${product.shortTitle}: ${product.valueLine}. Чтобы предложить точную связку и срок запуска (${product.setupTime}), подскажите, откуда сейчас приходит основной поток заявок и сколько примерно обращений в день?${signoff}`,
        friendly: `${greet} Рад знакомству — спасибо, что написали в maydi! Расскажу коротко: ${product.shortTitle} ${product.valueLine}. Подскажите, пожалуйста, откуда сейчас чаще всего пишут клиенты${companyRef}${nicheRef} — WhatsApp, Instagram или сайт — и сколько заявок примерно в день? Подберу лучший вариант без лишнего.${signoff}`,
        short: `${greet} Спасибо за заявку в maydi. ${product.shortTitle}: ${product.valueLine}. Подскажите, откуда идут заявки и сколько примерно в день?${signoff}`,
      }),
    },
    {
      id: "first-cold",
      category: "first_touch",
      categoryLabel: getCategoryLabel("first_touch"),
      title: "Аккуратное холодное касание",
      whenToUse: "Первый контакт с собственником или РОПом по базе контактов / рекомендациям.",
      tags: ["холодный", "исходящий", "оффер"],
      text: tonePick({
        business: `${greet} Пишу по делу${companyRef}. В проектах${nicheRef} мы часто видим одну ситуацию: ${painRef}. В maydi мы внедряем ${product.shortTitle} — ${product.valueLine}. Запуск занимает ${product.setupTime}. Уместно ли прислать короткий пример сценария под вашу нишу и расчёт окупаемости?${signoff}`,
        friendly: `${greet} Увидел ваш проект${companyRef} и решил написать коротко — обычно${nicheRef} ${painRef}. Мы в maydi собираем ${product.shortTitle}: ${product.valueLine}. Запускаемся за ${product.setupTime}. Если актуально, могу скинуть живой пример, как это выглядит в переписке — посмотреть без обязательств?${signoff}`,
        short: `${greet} В проектах${nicheRef} обычно ${painRef}. ${product.shortTitle} закрывает это за ${product.setupTime}. Скинуть короткий пример?${signoff}`,
      }),
    },

    // --- КВАЛИФИКАЦИЯ (2) ---
    {
      id: "qual-volume",
      category: "qualification",
      categoryLabel: getCategoryLabel("qualification"),
      title: "Объём заявок, каналы и потеря лидов",
      whenToUse: "После ответа клиента на первое касание, чтобы быстро оценить потенциал сделки.",
      tags: ["объём", "каналы", "боли"],
      text: tonePick({
        business: `${greet} Чтобы не тратить Ваше время на общую презентацию, уточню 3 коротких пункта${companyRef}:\n1) Сколько примерно заявок поступает в день и в какие каналы (WhatsApp, Instagram, сайт)?\n2) Есть ли сейчас CRM и сколько менеджеров обрабатывают переписки?\n3) Где, по Вашим ощущениям, теряется больше всего клиентов — в скорости ответа, на этапе КП или в дожиме?\nНа основе ответов сразу предложу план запуска и расчёт потерь.${signoff}`,
        friendly: `${greet} Чтобы сразу попасть в точку${companyRef}, ответьте буквально в 3 коротких пункта:\n1) Куда чаще всего пишут клиенты и сколько заявок в день?\n2) Как сейчас ведёте клиентов — таблица, CRM или просто в чатах?\n3) Что сейчас бесит больше всего: долгие ответы, забытые переписки или непонятно, какая реклама окупается?${signoff}`,
        short: `${greet} Подскажите 3 вещи${companyRef}: 1) сколько заявок в день и откуда, 2) есть ли CRM, 3) где сейчас больше всего потерь?${signoff}`,
      }),
    },
    {
      id: "qual-budget-lpr",
      category: "qualification",
      categoryLabel: getCategoryLabel("qualification"),
      title: "Сроки запуска и ответственный за решение",
      whenToUse: "Перед отправкой КП или назначением демонстрации.",
      tags: ["сроки", "ЛПР", "приоритет"],
      text: tonePick({
        business: `${greet} Благодарю за детали. По Вашей задаче хорошо подходит ${product.shortTitle} (запуск за ${product.setupTime}). Подскажите, когда Вы планируете закрыть этот вопрос — в ближайшие пару недель или присматриваетесь на следующий месяц? И нужно ли подключить к обсуждению партнёра, маркетолога или руководителя отдела продаж, чтобы все увидели расчёт сразу?${signoff}`,
        friendly: `${greet} Супер, картина ясна — ${product.shortTitle} сюда ложится отлично, запустить можем за ${product.setupTime}. Подскажите, когда хотели бы стартовать: прямо сейчас или ближе к следующему месяцу? И кто ещё обычно участвует в решении — можно сразу всех добавить в чат или короткий созвон.${signoff}`,
        short: `${greet} Задача понятна, запуск — ${product.setupTime}. Когда планируете старт и кто ещё участвует в решении?${signoff}`,
      }),
    },

    // --- ВОЗРАЖЕНИЯ (6) ---
    {
      id: "obj-expensive",
      category: "objections",
      categoryLabel: getCategoryLabel("objections"),
      title: "«Дорого»",
      whenToUse: "Когда клиент сравнивает стоимость решения в вакууме, без привязки к потерянной выручке.",
      tags: ["цена", "ROI", "окупаемость"],
      text: tonePick({
        business: `${greet} Понимаю, бюджет всегда важно считать. Давайте посмотрим на цифры${companyRef}: при Вашем потоке теряется ${roiSnippet}. ${priceLine ? priceLine + " " : ""}Даже если ${product.shortTitle} вернёт лишь часть этих обращений, решение окупается уже с первых продаж, а дальше работает на прибыль каждый месяц. Можем стартовать с минимального модуля, чтобы проверить эффект на реальных заявках без переплаты. Такой вариант подойдёт?${signoff}`,
        friendly: `${greet} Полностью понимаю — деньги всегда хочется вкладывать с умом. Но если прикинуть по цифрам${companyRef}, сейчас уходит ${roiSnippet}. ${priceLine ? priceLine + " " : ""}Мы не предлагаем покупать всё сразу: можно подключить только один нужный модуль, увидеть результат на живых заявках и потом расширяться. Как вам такой спокойный старт?${signoff}`,
        short: `${greet} По цифрам${companyRef} сейчас теряется ${roiSnippet}. ${priceLine ? priceLine + " " : ""}Можем начать с одного модуля и окупить его на первых сделках. Обсудим?${signoff}`,
      }),
    },
    {
      id: "obj-think",
      category: "objections",
      categoryLabel: getCategoryLabel("objections"),
      title: "«Подумаю / скиньте презентацию»",
      whenToUse: "Когда клиент берёт паузу без явной причины или хочет «посмотреть на почте».",
      tags: ["пауза", "презентация", "сомнение"],
      text: tonePick({
        business: `${greet} Конечно, отправлю короткий разбор${catalogLine}. Чтобы не оставить без ответа важные нюансы, подскажите честно: на чём сейчас главное сомнение — в том, подойдёт ли ${product.shortTitle} под Вашу нишу${nicheRef}, в сроках запуска или в стоимости? Так я сразу приложу точный ответ по Вашему вопросу и договоримся, когда вернуться за решением.${signoff}`,
        friendly: `${greet} Конечно, скину всё коротко и без воды${catalogLine}. А подскажите по-честному, что больше всего хочется взвесить — как это сработает именно${nicheRef}, сколько стоит или как быстро запустится? Отвечу сразу в двух строках, чтобы было проще принять решение.${signoff}`,
        short: `${greet} Отправляю описание${catalogLine}. Подскажите, в чём главное сомнение: окупаемость, цена или как это работает${nicheRef}?${signoff}`,
      }),
    },
    {
      id: "obj-have-team",
      category: "objections",
      categoryLabel: getCategoryLabel("objections"),
      title: "«Уже есть менеджеры / CRM»",
      whenToUse: "Когда клиент думает, что решение заменяет сотрудников или дублирует текущую CRM.",
      tags: ["менеджеры", "CRM", "интеграция"],
      text: tonePick({
        business: `${greet} Отлично, что команда и CRM уже выстроены — нам не нужно их ломать или заменять. ${product.shortTitle} усиливает текущий процесс: забирает рутину в первые секунды ответа, не спит ночью и в выходные, а менеджерам передаёт уже квалифицированного клиента прямо в CRM. Это снимает перегрузку и повышает конверсию существующей команды.${signoff}`,
        friendly: `${greet} Это как раз плюс! Мы не заменяем ваших менеджеров и текущую CRM — наоборот, разгружаем их. ${product.shortTitle} встречает клиента за 5 секунд днём и ночью, отвечает на частые вопросы и аккуратно передаёт горячую заявку менеджеру. В итоге команда не выгорает, а закрывает больше сделок.${signoff}`,
        short: `${greet} Мы не заменяем менеджеров и CRM — ${product.shortTitle} берёт первые ответы 24/7 и передаёт горячие заявки команде.${signoff}`,
      }),
    },
    {
      id: "obj-ai-mistakes",
      category: "objections",
      categoryLabel: getCategoryLabel("objections"),
      title: "«Боюсь, ИИ будет ошибаться и портить репутацию»",
      whenToUse: "Когда есть страх некорректных ответов или потери контроля над перепиской.",
      tags: ["ИИ", "качество", "контроль"],
      text: tonePick({
        business: `${greet} Очень правильный вопрос. В maydi AI-продавец не придумывает факты от себя: он работает строго по Вашей базе знаний, ценам, ограничениям и правилам передачи диалога. Если вопрос нестандартный или клиент просит человека, диалог сразу переходит менеджеру. Плюс до боевого запуска мы прогоняем реальные сценарии в закрытой песочнице и всё проверяем вместе с Вами.${signoff}`,
        friendly: `${greet} Понимаю этот страх на 100%, поэтому у нас всё под жёстким контролем. Бот отвечает только по вашим реальным ценам и правилам — ничего не выдумывает. На любой сложный вопрос он спокойно зовёт менеджера. А перед запуском мы тестируем его на ваших частых вопросах в песочнице, пока результат не понравится вам лично.${signoff}`,
        short: `${greet} AI отвечает строго по вашей базе знаний, на сложном зовёт менеджера, а до запуска всё тестируем в песочнице.${signoff}`,
      }),
    },
    {
      id: "obj-no-time",
      category: "objections",
      categoryLabel: getCategoryLabel("objections"),
      title: "«Нет времени на внедрение»",
      whenToUse: "Когда собственник перегружен операционкой и боится долгой настройки.",
      tags: ["время", "внедрение", "под ключ"],
      text: tonePick({
        business: `${greet} Именно поэтому настройку берём на себя. От Вашей команды понадобится около 20–30 минут на старте, чтобы передать прайс, частые вопросы и доступы к каналам. Дальше сборку, сценарии и тестирование делаем мы за ${product.setupTime} и показываем уже готовый результат. В итоге вы не тратите недели на внедрение, а наоборот освобождаете время команды.${signoff}`,
        friendly: `${greet} Тут переживать не нужно — с вас буквально 20–30 минут на старте, чтобы скинуть прайс и ответить на пару вопросов о клиентах. Всё остальное собираем и тестируем сами за ${product.setupTime}. Приходим уже с готовой системой на проверку.${signoff}`,
        short: `${greet} Настройку делаем сами за ${product.setupTime} — от вас понадобится всего 20–30 минут на старте.${signoff}`,
      }),
    },
    {
      id: "obj-cases",
      category: "objections",
      categoryLabel: getCategoryLabel("objections"),
      title: "«Покажите кейсы / как это выглядит вживую»",
      whenToUse: "Когда клиент хочет убедиться в качестве продукта перед решением.",
      tags: ["кейсы", "демо", "пример"],
      text: tonePick({
        business: `${greet} Лучший кейс — показать работу на Вашем сценарии. Мы можем за 15 минут провести живую демонстрацию: покажу реальный диалог в WhatsApp, автоматическую квалификацию, передачу карточки в CRM и аналитику потерь.${catalogLine} Напишите, пожалуйста, удобный день и время — сегодня или завтра?${signoff}`,
        friendly: `${greet} Легко! Вместо сухих слайдов предлагаю за 15 минут посмотреть всё вживую прямо на примере${nicheRef}: как клиент пишет, как система отвечает и как заявка попадает в CRM.${catalogLine} Когда удобнее глянуть — сегодня во второй половине дня или завтра?${signoff}`,
        short: `${greet} Покажу за 15 минут вживую на вашем сценарии: диалог, CRM и аналитику.${catalogLine} Когда удобно — сегодня или завтра?${signoff}`,
      }),
    },

    // --- ДОЖИМ ПОСЛЕ КП (3) ---
    {
      id: "followup-d1",
      category: "followup",
      categoryLabel: getCategoryLabel("followup"),
      title: "Дожим · День 1 после КП",
      whenToUse: "Через 24 часа после отправки КП или презентации, если клиент промолчал.",
      tags: ["дожим", "день 1", "КП"],
      text: tonePick({
        business: `${greet} Направлял Вам вчера предложение по ${product.shortTitle}${companyRef}. Подскажите, удалось ли ознакомиться? Если есть вопросы по этапам запуска (${product.setupTime}), интеграциям или условиям, готов разобрать их в переписке или на коротком 10-минутном созвоне.${signoff}`,
        friendly: `${greet} Проверяю, дошло ли вчерашнее предложение по ${product.shortTitle}${companyRef} и получилось ли глянуть? Если что-то непонятно или хотите подкрутить состав модулей под задачу — просто напишите, быстро поправим.${signoff}`,
        short: `${greet} Удалось глянуть вчерашнее предложение по ${product.shortTitle}${companyRef}? Есть вопросы по запуску или цене?${signoff}`,
      }),
    },
    {
      id: "followup-d3",
      category: "followup",
      categoryLabel: getCategoryLabel("followup"),
      title: "Дожим · День 3 (расчёт потерь в ₸)",
      whenToUse: "На 3-й день молчания — вернуть внимание через конкретные цифры упущенной выручки.",
      tags: ["дожим", "день 3", "потери", "ROI"],
      text: tonePick({
        business: `${greet} Коротко вернусь с цифрами${companyRef}: по нашей оценке, при текущем потоке ежемесячно теряется ${roiSnippet}. Каждый месяц откладывания внедрения обходится бизнесу именно в эту сумму. При этом ${product.shortTitle} запускается за ${product.setupTime}${priceLine ? " (" + priceText + ")" : ""}. Давайте на 10 минут проверим, какая часть этих потерь реальна именно у Вас, и решим, есть ли смысл стартовать сейчас?${signoff}`,
        friendly: `${greet} Прикинул ещё раз цифры${companyRef}, решил поделиться: даже при аккуратном расчёте мимо кассы уходит ${roiSnippet}. Обидно терять эти деньги просто из-за паузы, тем более ${product.shortTitle} запускается за ${product.setupTime}. Может, созвонимся на 10 минут — спокойно сверим расчёт с вашими реальными данными?${signoff}`,
        short: `${greet} Напомню о цифрах${companyRef}: мимо кассы уходит ${roiSnippet}. Запуск — ${product.setupTime}. Сверим расчёт на 10 минут?${signoff}`,
      }),
    },
    {
      id: "followup-d7",
      category: "followup",
      categoryLabel: getCategoryLabel("followup"),
      title: "Дожим · День 7 (мягкое закрытие ветки)",
      whenToUse: "Через неделю молчания — аккуратно получить честное «да / позже / нет».",
      tags: ["дожим", "день 7", "финал"],
      text: tonePick({
        business: `${greet} Не хочу быть навязчивым, поэтому уточню один раз: тема ${product.shortTitle}${companyRef} для Вас сейчас актуальна или лучше отложить на следующий месяц? Буду признателен за короткий ответ — «1» (актуально, обсудим детали), «2» (вернёмся позже), «3» (пока не нужно).${signoff}`,
        friendly: `${greet} Чтобы не засыпать вас сообщениями, спрошу коротко: вопрос с ${product.shortTitle}${companyRef} ещё в приоритете или пока на паузе? Можно просто цифрой: 1 — обсуждаем, 2 — напиши через месяц, 3 — пока закрываем.${signoff}`,
        short: `${greet} Чтобы не отвлекать: по ${product.shortTitle}${companyRef} 1 — актуально, 2 — позже, 3 — не нужно?${signoff}`,
      }),
    },

    // --- ЗАКРЫТИЕ (2) ---
    {
      id: "close-demo",
      category: "closing",
      categoryLabel: getCategoryLabel("closing"),
      title: "Закрытие на созвон / живое демо",
      whenToUse: "Когда клиент проявил интерес и нужно зафиксировать точный слот времени.",
      tags: ["демо", "созвон", "слот"],
      text: tonePick({
        business: `${greet} Предлагаю зафиксировать 15-минутное демо${companyRef}: покажу готовую работу ${product.shortTitle} и сразу соберём план запуска на ${product.setupTime}. Вам удобнее завтра в 11:00 или в 15:00 по времени Астаны / Алматы? После подтверждения пришлю ссылку на встречу.${signoff}`,
        friendly: `${greet} Давайте тогда посмотрим всё вживую за 15 минут${companyRef} — без долгих презентаций, только практика и конкретный план запуска. Вам лучше завтра в 11:00 или в 15:00?${signoff}`,
        short: `${greet} Давайте 15-минутное демо${companyRef}. Удобнее завтра в 11:00 или в 15:00?${signoff}`,
      }),
    },
    {
      id: "close-start",
      category: "closing",
      categoryLabel: getCategoryLabel("closing"),
      title: "Закрытие на старт / пилот",
      whenToUse: "Когда клиент согласен с ценностью и ценой — переводим в оплату и запуск.",
      tags: ["старт", "оплата", "пилот"],
      text: tonePick({
        business: `${greet} Отлично, фиксируем старт ${product.shortTitle}${companyRef}.${priceLine ? " " + priceLine : ""} Чтобы запуститься за ${product.setupTime}, пришлю реквизиты и короткий чек-лист для старта (прайс, частые вопросы и доступы к каналам). Подскажите, на какое юрлицо / контакт оформить счёт и куда удобнее отправить чек-лист?${signoff}`,
        friendly: `${greet} Класс, стартуем с ${product.shortTitle}${companyRef}!${priceLine ? " " + priceLine : ""} Скину реквизиты и короткий список из 3 пунктов для запуска — управимся за ${product.setupTime}. На кого выставить счёт и сюда же прислать чек-лист?${signoff}`,
        short: `${greet} Запускаем ${product.shortTitle}${companyRef} (${product.setupTime}).${priceLine ? " " + priceLine : ""} На кого оформить счёт?${signoff}`,
      }),
    },
  ];

  const followupItems = scripts.filter((item) => item.category === "followup");
  const fullFollowupChain = followupItems
    .map((item) => `${item.title}\n${item.text}`)
    .join("\n\n---\n\n");

  return {
    roi,
    scripts,
    fullFollowupChain,
  };
}
