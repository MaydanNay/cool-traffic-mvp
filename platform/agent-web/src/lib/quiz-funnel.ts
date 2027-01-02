/**
 * Изоморфная модель, готовые шаблоны и движок квалификации квиз-воронок.
 * Не использует Node-модули — безопасно импортируется на клиенте, сервере и в тестах.
 */

export type QuizOption = {
  id: string;
  label: string;
  score: number;
  tag?: string;
};

export type QuizQuestion = {
  id: string;
  title: string;
  subtitle?: string;
  options: QuizOption[];
};

export type QuizCapiMode = "qualified_only" | "all_leads";

export type QuizDefinition = {
  slug: string;
  title: string;
  niche: string;
  badge: string;
  headline: string;
  subheadline: string;
  bonusText: string;
  ctaLabel: string;
  estimatedMinutes: string;
  qualificationThreshold: number;
  estimatedDealValueKzt: number;
  capiMode: QuizCapiMode;
  whatsappPhone?: string;
  thankYouTitle: string;
  thankYouBody: string;
  questions: QuizQuestion[];
  isBuiltIn?: boolean;
  updatedAt?: string;
};

export type QuizAnswerInput = {
  questionId: string;
  optionId: string;
};

export type QuizQualificationTier = "hot" | "warm" | "cold";

export type QuizEvaluationResult = {
  score: number;
  maxScore: number;
  scorePct: number;
  qualified: boolean;
  tier: QuizQualificationTier;
  tierLabel: string;
  summaryLines: string[];
  matchedAnswers: Array<{
    questionId: string;
    questionTitle: string;
    optionId: string;
    optionLabel: string;
    score: number;
  }>;
  shouldSendCapi: boolean;
  capiEventType: "qualified_lead" | "lead_captured";
};

export type QuizAttribution = {
  fbclid?: string;
  fbc?: string;
  fbp?: string;
  adId?: string;
  campaignId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  pageUrl?: string;
};

export const QUIZ_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const FBCLID_RE = /^[A-Za-z0-9._-]{6,200}$/;
const MAX_QUESTIONS = 8;
const MIN_QUESTIONS = 2;
const MAX_OPTIONS = 6;
const MIN_OPTIONS = 2;

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/** Оставляет только цифры телефона (7–15 символов) для безопасной ссылки wa.me. */
export function sanitizePhoneDigits(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  if (digits.length === 11 && digits.startsWith("8")) {
    return `7${digits.slice(1)}`;
  }
  return digits;
}

/** Как связаться по заявке: телефон, @telegram, t.me или почта. */
export function quizContactProblem(raw: string): string | null {
  const contact = raw.trim();
  const known =
    /^@[A-Za-z0-9_]{3,64}$/.test(contact) ||
    /^(?:https?:\/\/)?t\.me\/[A-Za-z0-9_]{3,64}\/?$/i.test(contact) ||
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) ||
    sanitizePhoneDigits(contact) !== "";
  return known ? null : "Проверьте контакт: нужен телефон с кодом или @имя в Telegram.";
}

/** Формирует корректный cookie-формат _fbc из параметра fbclid. Meta ждёт время в миллисекундах. */
export function buildFbcFromFbclid(fbclidRaw: string | undefined, nowMs = Date.now()): string | undefined {
  const fbclid = (fbclidRaw || "").trim();
  if (!FBCLID_RE.test(fbclid)) return undefined;
  return `fb.1.${nowMs}.${fbclid}`;
}

/** Собирает готовую ссылку для Meta Ads Manager с динамическими макросами. */
export function buildMetaAdQuizUrl(params: {
  origin: string;
  slug: string;
  workspaceId?: string;
  utmCampaign?: string;
}): string {
  const origin = params.origin.trim().replace(/\/$/, "");
  const slug = params.slug.trim();
  const base = `${origin}/quiz/${encodeURIComponent(slug)}`;
  const utmCampaign = (params.utmCampaign || slug)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80) || slug;

  const queryParts = [
    "utm_source=meta",
    "utm_medium=cpc",
    `utm_campaign=${encodeURIComponent(utmCampaign)}`,
    "ad_id={{ad.id}}",
    "campaign_id={{campaign.id}}",
  ];
  const ws = (params.workspaceId || "").trim();
  if (ws && ws !== "default") {
    queryParts.push(`ws=${encodeURIComponent(ws)}`);
  }
  return `${base}?${queryParts.join("&")}`;
}

/** 4 готовых квиз-воронки под рынок Казахстана (строго без запрещённых слов). */
export const BUILT_IN_QUIZZES: QuizDefinition[] = [
  {
    slug: "maydi-sales-system",
    title: "Расчёт системы продаж и автоматизации (maydi)",
    niche: "Услуги, клиники, онлайн-школы, B2B",
    badge: "Бесплатный разбор · 1 минута",
    headline: "Узнайте, сколько заявок и выручки вы теряете на рекламе и переписках",
    subheadline:
      "Ответьте на 4 коротких вопроса — подготовим расчёт точки роста, подходящий формат запуска и оценку окупаемости для вашей ниши.",
    bonusText: "Бонус: чек-лист быстрых правок Meta Ads и пример связки с CRM",
    ctaLabel: "Получить расчёт и план внедрения",
    estimatedMinutes: "1 минута",
    qualificationThreshold: 60,
    estimatedDealValueKzt: 350000,
    capiMode: "qualified_only",
    thankYouTitle: "Заявка принята — расчёт уже готовится",
    thankYouBody:
      "Менеджер maydi изучит ваши ответы и отправит персональный разбор в WhatsApp или Telegram в ближайшее рабочее время.",
    isBuiltIn: true,
    questions: [
      {
        id: "q-niche",
        title: "Какой у вас тип бизнеса?",
        options: [
          { id: "clinic", label: "Клиника / стоматология / бьюти", score: 25, tag: "clinic" },
          { id: "education", label: "Онлайн-школа / курсы / эксперт", score: 25, tag: "edu" },
          { id: "b2b", label: "Услуги / B2B / производство", score: 20, tag: "b2b" },
          { id: "start", label: "Только планирую запуск", score: 5, tag: "start" },
        ],
      },
      {
        id: "q-budget",
        title: "Какой рекламный бюджет в месяц планируете или уже тратите?",
        options: [
          { id: "high", label: "От 500 000 ₸ / мес", score: 35, tag: "budget_high" },
          { id: "mid", label: "200 000 – 500 000 ₸ / мес", score: 25, tag: "budget_mid" },
          { id: "low", label: "До 200 000 ₸ / мес", score: 12, tag: "budget_low" },
          { id: "none", label: "Пока без рекламы", score: 0, tag: "budget_none" },
        ],
      },
      {
        id: "q-speed",
        title: "Как быстро сейчас отвечают новым заявкам в WhatsApp / Instagram?",
        options: [
          { id: "slow", label: "Через 30+ минут или теряем часть чатов", score: 25, tag: "pain_speed" },
          { id: "manual", label: "В течение 5–15 минут, но всё вручную", score: 20, tag: "pain_manual" },
          { id: "fast", label: "До 5 минут, хотим усилить аналитику", score: 15, tag: "analytics" },
          { id: "nocrm", label: "Нет CRM, заявки живут в переписках", score: 25, tag: "pain_nocrm" },
        ],
      },
      {
        id: "q-goal",
        title: "Что важнее получить в ближайшие 30 дней?",
        options: [
          { id: "system", label: "Система под ключ: трафик + AI-продавец + CRM", score: 25, tag: "goal_full" },
          { id: "audit", label: "Остановить слив бюджета и увидеть ROI по креативам", score: 20, tag: "goal_roi" },
          { id: "self", label: "Настроить ИИ-инструменты для своей команды", score: 15, tag: "goal_team" },
          { id: "look", label: "Просто прицениваюсь", score: 0, tag: "goal_look" },
        ],
      },
    ],
  },
  {
    slug: "dental-implant-kz",
    title: "Расчёт стоимости имплантации зубов (КЗ)",
    niche: "Стоматология",
    badge: "Точный план лечения · 45 секунд",
    headline: "Рассчитайте стоимость имплантации под ключ и узнайте о рассрочке 0-0-12",
    subheadline:
      "Ответьте на 4 вопроса — врач-координатор подготовит 2 варианта плана лечения (стандарт и премиум) и свободные окна на бесплатную диагностику.",
    bonusText: "Бонус: бесплатный 3D-снимок КТ и разбор от хирурга-имплантолога при записи",
    ctaLabel: "Получить расчёт стоимости",
    estimatedMinutes: "45 секунд",
    qualificationThreshold: 55,
    estimatedDealValueKzt: 450000,
    capiMode: "qualified_only",
    thankYouTitle: "Расчёт сформирован!",
    thankYouBody:
      "Координатор клиники свяжется с вами в WhatsApp, пришлёт ориентировочную смету и поможет выбрать удобное время консультации.",
    isBuiltIn: true,
    questions: [
      {
        id: "d-count",
        title: "Сколько зубов требуется восстановить?",
        options: [
          { id: "one", label: "1 зуб", score: 20, tag: "1_tooth" },
          { id: "several", label: "2–4 зуба", score: 30, tag: "2_4_teeth" },
          { id: "full", label: "Вся челюсть (All-on-4 / All-on-6)", score: 35, tag: "full_jaw" },
          { id: "check", label: "Нужен осмотр врача", score: 15, tag: "consult" },
        ],
      },
      {
        id: "d-timing",
        title: "Когда планируете начать лечение?",
        options: [
          { id: "now", label: "В ближайшие 2 недели", score: 30, tag: "urgent" },
          { id: "month", label: "В течение 1–2 месяцев", score: 20, tag: "soon" },
          { id: "later", label: "Позже, пока изучаю цены", score: 5, tag: "later" },
        ],
      },
      {
        id: "d-city",
        title: "В каком городе удобно пройти диагностику?",
        options: [
          { id: "almaty", label: "Алматы", score: 20, tag: "almaty" },
          { id: "astana", label: "Астана", score: 20, tag: "astana" },
          { id: "shymkent", label: "Шымкент / другой город", score: 10, tag: "other_city" },
        ],
      },
      {
        id: "d-payment",
        title: "Какой формат оплаты рассматриваете?",
        options: [
          { id: "full_pay", label: "Оплата целиком (нужна лучшая цена)", score: 20, tag: "cash" },
          { id: "installment", label: "Рассрочка 0-0-12 / 0-0-24", score: 20, tag: "installment" },
          { id: "stage", label: "Поэтапная оплата по шагам", score: 15, tag: "stage" },
        ],
      },
    ],
  },
  {
    slug: "beauty-laser-kz",
    title: "Подбор курса лазерной эпиляции и цены",
    niche: "Салон красоты / лазерная эпиляция",
    badge: "Спеццена на 1-й визит",
    headline: "Подберите комплекс лазерной эпиляции со скидкой 30% на первую процедуру",
    subheadline:
      "Пройдите короткий тест из 4 вопросов: рассчитаем стоимость комплекса, количество процедур и покажем ближайшие свободные окошки.",
    bonusText: "Бонус: мини-уход после процедуры и консультация специалиста бесплатно",
    ctaLabel: "Узнать цену и забрать скидку",
    estimatedMinutes: "30 секунд",
    qualificationThreshold: 50,
    estimatedDealValueKzt: 45000,
    capiMode: "qualified_only",
    thankYouTitle: "Ваша персональная цена готова",
    thankYouBody:
      "Администратор напишет вам в WhatsApp с точным расчётом комплекса и свободными окошками на эту неделю.",
    isBuiltIn: true,
    questions: [
      {
        id: "b-zones",
        title: "Какие зоны хотите сделать?",
        options: [
          { id: "combo_max", label: "Комплекс «Всё тело» (выгоднее)", score: 35, tag: "full_body" },
          { id: "combo_mid", label: "3 популярные зоны (подмышки, бикини, голени)", score: 28, tag: "combo_3" },
          { id: "one_zone", label: "1–2 зоны на пробу", score: 15, tag: "single" },
        ],
      },
      {
        id: "b-exp",
        title: "Был ли уже опыт лазерной эпиляции?",
        options: [
          { id: "first", label: "Нет, это будет первый раз", score: 20, tag: "newbie" },
          { id: "switched", label: "Да, хочу сменить студию / аппарат", score: 25, tag: "switch" },
          { id: "support", label: "Да, нужны поддерживающие процедуры", score: 20, tag: "support" },
        ],
      },
      {
        id: "b-date",
        title: "Когда удобно записаться на визит?",
        options: [
          { id: "this_week", label: "На этой неделе", score: 30, tag: "this_week" },
          { id: "next_week", label: "В ближайшие 2 недели", score: 20, tag: "next_week" },
          { id: "browse", label: "Пока только узнаю цены", score: 5, tag: "browse" },
        ],
      },
      {
        id: "b-time",
        title: "Какое время вам комфортнее?",
        options: [
          { id: "morning", label: "Будни утром / днём", score: 15, tag: "morning" },
          { id: "evening", label: "Будни вечером после работы", score: 15, tag: "evening" },
          { id: "weekend", label: "Выходные", score: 15, tag: "weekend" },
        ],
      },
    ],
  },
  {
    slug: "education-course-kz",
    title: "Подбор программы обучения и расчёт окупаемости",
    niche: "Онлайн-образование",
    badge: "Карьерный тест · 1 минута",
    headline: "Узнайте, какой формат обучения быстрее выведет вас на первый доход",
    subheadline:
      "Ответьте на 4 вопроса — пришлём программу потока, примеры реальных кейсов учеников и расчёт рассрочки.",
    bonusText: "Бонус: мини-урок «Первые шаги и разбор 3 типовых ошибок новичков»",
    ctaLabel: "Получить программу и бонус",
    estimatedMinutes: "1 минута",
    qualificationThreshold: 55,
    estimatedDealValueKzt: 180000,
    capiMode: "qualified_only",
    thankYouTitle: "Тест пройден — программа отправляется",
    thankYouBody:
      "Куратор обучения напишет вам в WhatsApp или Telegram, отправит бонусный урок и ответит на все вопросы по тарифу.",
    isBuiltIn: true,
    questions: [
      {
        id: "e-level",
        title: "Какой у вас сейчас опыт?",
        options: [
          { id: "zero", label: "Полный новичок, хочу начать с базы", score: 20, tag: "zero" },
          { id: "base", label: "Есть базовые знания, хочу систему и клиентов", score: 30, tag: "base" },
          { id: "owner", label: "Предприниматель, хочу внедрить в свой бизнес", score: 30, tag: "owner" },
        ],
      },
      {
        id: "e-goal",
        title: "Какая главная цель на ближайшие 2–3 месяца?",
        options: [
          { id: "income", label: "Выйти на дополнительный доход от 300 000 ₸", score: 25, tag: "income" },
          { id: "scale", label: "Масштабировать текущий проект", score: 30, tag: "scale" },
          { id: "skill", label: "Освоить навык для работы в найме", score: 15, tag: "job" },
          { id: "curious", label: "Просто интересно посмотреть", score: 0, tag: "curious" },
        ],
      },
      {
        id: "e-format",
        title: "Какой формат обучения подходит больше?",
        options: [
          { id: "mentor", label: "С наставником и разбором домашних заданий", score: 25, tag: "mentor" },
          { id: "group", label: "Поток в группе с общим чатом", score: 20, tag: "group" },
          { id: "self", label: "Самостоятельно в записи", score: 10, tag: "self" },
        ],
      },
      {
        id: "e-start",
        title: "Когда готовы приступить к обучению?",
        options: [
          { id: "now", label: "В ближайший поток", score: 25, tag: "ready_now" },
          { id: "month", label: "Через месяц", score: 15, tag: "ready_month" },
          { id: "unsure", label: "Пока не определился", score: 0, tag: "unsure" },
        ],
      },
    ],
  },
];

/** Строгая валидация и санитизация описания квиза из редактора или БД. */
export function sanitizeQuizDefinition(
  raw: unknown
): { ok: true; quiz: QuizDefinition } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Некорректный формат данных квиза." };
  }
  const obj = raw as Record<string, unknown>;

  const slug = cleanText(obj.slug, 63).toLowerCase();
  if (!QUIZ_SLUG_RE.test(slug)) {
    return {
      ok: false,
      error: "Адрес квиза: от 2 до 63 символов, только латинские буквы, цифры и дефис, не начинается с дефиса.",
    };
  }

  const title = cleanText(obj.title, 120);
  if (title.length < 3) {
    return { ok: false, error: "Укажите название квиза (минимум 3 символа)." };
  }

  const headline = cleanText(obj.headline, 180);
  if (headline.length < 5) {
    return { ok: false, error: "Укажите заголовок первого экрана (минимум 5 символов)." };
  }

  const rawQuestions = Array.isArray(obj.questions) ? obj.questions : [];
  if (rawQuestions.length < MIN_QUESTIONS || rawQuestions.length > MAX_QUESTIONS) {
    return {
      ok: false,
      error: `В квизе должно быть от ${MIN_QUESTIONS} до ${MAX_QUESTIONS} вопросов.`,
    };
  }

  const seenQ = new Set<string>();
  const questions: QuizQuestion[] = [];

  for (let qi = 0; qi < rawQuestions.length; qi++) {
    const qRaw = rawQuestions[qi];
    if (!qRaw || typeof qRaw !== "object" || Array.isArray(qRaw)) {
      return { ok: false, error: `Некорректный вопрос №${qi + 1}.` };
    }
    const qObj = qRaw as Record<string, unknown>;
    const qIdRaw = cleanText(qObj.id, 48).toLowerCase().replace(/[^a-z0-9_-]/g, "");
    const qId = qIdRaw && !seenQ.has(qIdRaw) ? qIdRaw : `q-${qi + 1}`;
    seenQ.add(qId);

    const qTitle = cleanText(qObj.title, 160);
    if (qTitle.length < 3) {
      return { ok: false, error: `Заполните текст вопроса №${qi + 1}.` };
    }

    const rawOptions = Array.isArray(qObj.options) ? qObj.options : [];
    if (rawOptions.length < MIN_OPTIONS || rawOptions.length > MAX_OPTIONS) {
      return {
        ok: false,
        error: `В вопросе №${qi + 1} должно быть от ${MIN_OPTIONS} до ${MAX_OPTIONS} вариантов ответа.`,
      };
    }

    const seenOpt = new Set<string>();
    const options: QuizOption[] = [];
    for (let oi = 0; oi < rawOptions.length; oi++) {
      const oRaw = rawOptions[oi];
      if (!oRaw || typeof oRaw !== "object" || Array.isArray(oRaw)) {
        return { ok: false, error: `Некорректный вариант в вопросе №${qi + 1}.` };
      }
      const oObj = oRaw as Record<string, unknown>;
      const oIdRaw = cleanText(oObj.id, 48).toLowerCase().replace(/[^a-z0-9_-]/g, "");
      const oId = oIdRaw && !seenOpt.has(oIdRaw) ? oIdRaw : `${qId}-o${oi + 1}`;
      seenOpt.add(oId);

      const label = cleanText(oObj.label, 120);
      if (label.length < 1) {
        return { ok: false, error: `Заполните текст варианта №${oi + 1} в вопросе №${qi + 1}.` };
      }

      const scoreNum = Number(oObj.score);
      const score = Number.isFinite(scoreNum)
        ? Math.max(0, Math.min(100, Math.round(scoreNum)))
        : 0;
      const tag = cleanText(oObj.tag, 40) || undefined;

      options.push({ id: oId, label, score, ...(tag ? { tag } : {}) });
    }

    const subtitle = cleanText(qObj.subtitle, 160) || undefined;
    questions.push({ id: qId, title: qTitle, ...(subtitle ? { subtitle } : {}), options });
  }

  const thresholdNum = Number(obj.qualificationThreshold);
  const qualificationThreshold = Number.isFinite(thresholdNum)
    ? Math.max(0, Math.min(100, Math.round(thresholdNum)))
    : 55;

  const dealValueNum = Number(obj.estimatedDealValueKzt);
  const estimatedDealValueKzt = Number.isFinite(dealValueNum)
    ? Math.max(0, Math.min(100_000_000, Math.round(dealValueNum)))
    : 0;

  const capiMode: QuizCapiMode = obj.capiMode === "all_leads" ? "all_leads" : "qualified_only";
  const whatsappPhone = sanitizePhoneDigits(obj.whatsappPhone) || undefined;

  return {
    ok: true,
    quiz: {
      slug,
      title,
      niche: cleanText(obj.niche, 100) || "Услуги",
      badge: cleanText(obj.badge, 80) || "Экспресс-расчёт",
      headline,
      subheadline:
        cleanText(obj.subheadline, 320) ||
        "Ответьте на несколько вопросов и получите персональный расчёт.",
      bonusText: cleanText(obj.bonusText, 180) || "Бонус: разбор вашей ситуации после заявки",
      ctaLabel: cleanText(obj.ctaLabel, 60) || "Получить расчёт",
      estimatedMinutes: cleanText(obj.estimatedMinutes, 32) || "1 минута",
      qualificationThreshold,
      estimatedDealValueKzt,
      capiMode,
      ...(whatsappPhone ? { whatsappPhone } : {}),
      thankYouTitle: cleanText(obj.thankYouTitle, 120) || "Заявка принята!",
      thankYouBody:
        cleanText(obj.thankYouBody, 320) ||
        "Спасибо! Мы изучим ответы и свяжемся с вами в ближайшее время.",
      questions,
      updatedAt: new Date().toISOString(),
    },
  };
}

/** Что мешает сохранить квиз. Сервер такие значения молча исправил бы или отбросил. */
export function quizProblem(quiz: QuizDefinition): string | null {
  const checked = sanitizeQuizDefinition(quiz);
  if (!checked.ok) return checked.error;
  const between = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max;
  const badQuestion = quiz.questions.findIndex((q) => q.options.some((o) => !between(o.score, 100)));
  if (badQuestion >= 0) return `Вопрос ${badQuestion + 1}: укажите баллы целым числом от 0 до 100 за каждый ответ.`;
  if (!between(quiz.qualificationThreshold, 100)) return "Укажите порог целым числом от 0 до 100%.";
  if (!between(quiz.estimatedDealValueKzt, 100_000_000)) return "Укажите примерный чек целым числом до 100 млн ₸.";
  if ((quiz.whatsappPhone ?? "").trim() && !sanitizePhoneDigits(quiz.whatsappPhone)) {
    return "Проверьте номер WhatsApp: нужно от 7 до 15 цифр.";
  }
  return null;
}

/**
 * Детерминированная оценка ответов квиза (работает строго по схеме вопросов).
 * Несуществующие ID вариантов и дубли вопросов игнорируются — накрутка баллов невозможна.
 */
export function evaluateQuizSubmission(
  quiz: QuizDefinition,
  answers: QuizAnswerInput[]
): QuizEvaluationResult {
  const questionMap = new Map(quiz.questions.map((q) => [q.id, q]));
  const usedQuestions = new Set<string>();

  const maxScore = quiz.questions.reduce(
    (sum, q) => sum + q.options.reduce((m, o) => Math.max(m, o.score), 0),
    0
  );

  let score = 0;
  const matchedAnswers: QuizEvaluationResult["matchedAnswers"] = [];
  const summaryLines: string[] = [];

  for (const ans of answers) {
    if (!ans || typeof ans.questionId !== "string" || typeof ans.optionId !== "string") continue;
    if (usedQuestions.has(ans.questionId)) continue;
    const question = questionMap.get(ans.questionId);
    if (!question) continue;
    const option = question.options.find((o) => o.id === ans.optionId);
    if (!option) continue;

    usedQuestions.add(ans.questionId);
    score += Math.max(0, option.score);
    matchedAnswers.push({
      questionId: question.id,
      questionTitle: question.title,
      optionId: option.id,
      optionLabel: option.label,
      score: Math.max(0, option.score),
    });
    summaryLines.push(`${question.title} → ${option.label}`);
  }

  const scorePct = maxScore > 0 ? Math.min(100, Math.round((score / maxScore) * 100)) : 0;
  const qualified = scorePct >= quiz.qualificationThreshold;
  const warmThreshold = Math.max(25, quiz.qualificationThreshold - 25);

  const tier: QuizQualificationTier = qualified
    ? "hot"
    : scorePct >= warmThreshold
      ? "warm"
      : "cold";

  const tierLabel =
    tier === "hot"
      ? "Горячий · квалифицирован"
      : tier === "warm"
        ? "Тёплый"
        : "Холодный";

  const shouldSendCapi = quiz.capiMode === "all_leads" || qualified;
  const capiEventType = qualified ? "qualified_lead" : "lead_captured";

  return {
    score,
    maxScore,
    scorePct,
    qualified,
    tier,
    tierLabel,
    summaryLines,
    matchedAnswers,
    shouldSendCapi,
    capiEventType,
  };
}
