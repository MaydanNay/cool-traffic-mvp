/**
 * Изоморфный движок экспресс-аудита рекламного кабинета Meta Ads.
 * Не использует Node-модули — безопасно импортируется и в клиентских компонентах, и на сервере.
 */

export type MetaAdsCurrency = "KZT" | "USD";

export type MetaAdRow = {
  id: string;
  campaignName: string;
  adName: string;
  spend: number;
  impressions: number;
  clicks: number;
  leads: number;
  frequency?: number | null;
  ctrPct?: number | null;
  cpl?: number | null;
};

export type MetaAdsAuditInput = {
  clientName: string;
  niche: string;
  periodLabel: string;
  targetCplKzt: number;
  currency: MetaAdsCurrency;
  usdToKztRate: number;
  managerName?: string;
  /** Клиент на своём сервере: подписываем его именем и не предлагаем тарифы maydi */
  clientBrand?: string;
  rows: MetaAdRow[];
};

export type MetaAdVerdict = "winner" | "ok" | "warning" | "waste";

export type AuditedMetaAdRow = MetaAdRow & {
  spendKzt: number;
  cplKzt: number | null;
  ctrPct: number | null;
  frequency: number | null;
  verdict: MetaAdVerdict;
  wastedSpendKzt: number;
  reasons: string[];
  action: string;
};

export type AuditFinding = {
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string;
  impactKzt: number;
};

export type AuditActionDay = {
  dayLabel: string;
  title: string;
  detail: string;
};

export type RecommendedOffer = {
  tier: "agency_full" | "ai_targetolog";
  title: string;
  priceRange: string;
  rationale: string;
  bullets: string[];
  cta: string;
};

export type MetaAdsAuditReport = {
  clientName: string;
  niche: string;
  periodLabel: string;
  targetCplKzt: number;
  currency: MetaAdsCurrency;
  usdToKztRate: number;
  managerName: string;
  totalSpendKzt: number;
  totalLeads: number;
  totalImpressions: number;
  totalClicks: number;
  avgCplKzt: number | null;
  avgCtrPct: number | null;
  avgFrequency: number | null;
  adsCount: number;
  healthScore: number;
  grade: "A" | "B" | "C" | "D";
  gradeLabel: string;
  wastedSpendKzt: number;
  wastedSharePct: number;
  potentialExtraLeads: number;
  rows: AuditedMetaAdRow[];
  killList: AuditedMetaAdRow[];
  scaleList: AuditedMetaAdRow[];
  findings: AuditFinding[];
  actionPlan7Days: AuditActionDay[];
  recommendedOffer: RecommendedOffer;
  messengerSummary: string;
};

export type MetaAdsCsvParseResult = {
  rows: MetaAdRow[];
  warnings: string[];
  detectedCurrency: MetaAdsCurrency;
};

export type MetaAuditPreset = {
  id: string;
  label: string;
  clientName: string;
  niche: string;
  periodLabel: string;
  targetCplKzt: number;
  currency: MetaAdsCurrency;
  rows: MetaAdRow[];
};

const MAX_CSV_ROWS = 500;
const AGENCY_SPEND_THRESHOLD_KZT = 350_000;
const AGENCY_WASTE_THRESHOLD_KZT = 90_000;

/** Форматирование суммы в тенге с пробелами по локали ru-RU. */
export function formatKzt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${Math.round(value).toLocaleString("ru-RU")} ₸`;
}

/** Форматирование процентов с одним знаком после запятой. */
export function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(1).replace(".", ",")}%`;
}

/** Очистка числа из локализованной строки CSV (пробелы, валюты, проценты, запятая/точка). */
export function parseLocaleNumber(
  raw: string | null | undefined,
  options?: { isDecimalMetric?: boolean }
): number {
  if (!raw) return 0;
  let cleaned = raw
    .replace(/\u00A0|\u202F/g, " ")
    .replace(/₸|\$|€|£|KZT|USD|RUB|EUR|%/gi, "")
    .replace(/\s+/g, "")
    .trim();

  if (!cleaned || cleaned === "-" || cleaned === "—") return 0;

  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");

  if (hasComma && hasDot) {
    // Последний разделитель считаем десятичным, остальные — разделителями тысяч.
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (hasComma) {
    const parts = cleaned.split(",");
    if (options?.isDecimalMetric && parts.length === 2) {
      // Для дробных метрик (частота, CTR) единственная запятая всегда десятичный разделитель.
      cleaned = `${parts[0]}.${parts[1]}`;
    } else if (parts.length === 2 && parts[1].length === 3 && parts[0] !== "0") {
      cleaned = parts.join("");
    } else if (parts.length === 2) {
      cleaned = `${parts[0]}.${parts[1]}`;
    } else {
      cleaned = parts.join("");
    }
  } else if (hasDot) {
    const parts = cleaned.split(".");
    if (parts.length > 2) {
      cleaned = parts.join("");
    }
  }

  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/** Определение разделителя CSV по первой непустой строке вне кавычек. */
function detectCsvDelimiter(firstLine: string): "," | ";" | "\t" {
  const counts: Record<"," | ";" | "\t", number> = { ",": 0, ";": 0, "\t": 0 };
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === "," || ch === ";" || ch === "\t")) {
      counts[ch]++;
    }
  }
  if (counts[";"] > counts[","] && counts[";"] >= counts["\t"]) return ";";
  if (counts["\t"] > counts[","] && counts["\t"] > counts[";"]) return "\t";
  return ",";
}

/** Полноценный RFC-4180 разбор CSV с поддержкой кавычек и переносов строк внутри ячеек. */
function parseCsvMatrix(text: string, delimiter: "," | ";" | "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim().length > 0)) {
        rows.push(row);
      }
      row = [];
      continue;
    }
    field += ch;
  }

  row.push(field);
  if (row.some((cell) => cell.trim().length > 0)) {
    rows.push(row);
  }
  return rows;
}

function normalizeHeader(raw: string): string {
  return raw
    .replace(/\uFEFF/g, "")
    .replace(/\u00A0/g, " ")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

const COST_HEADER_EXCLUDES = ["cost per", "цена за", "стоимость", "cpc", "cpm", "cpl"];

function findColumnIndex(headers: string[], aliases: string[], exclude: string[] = []): number {
  // Сначала ищем точное совпадение, затем по подстроке для заголовков вида "Amount spent (USD)".
  for (const alias of aliases) {
    const exact = headers.findIndex((h) => h === alias);
    if (exact !== -1) return exact;
  }
  for (const alias of aliases) {
    const partial = headers.findIndex(
      (h) =>
        (h.startsWith(alias) || h.includes(alias)) &&
        !exclude.some((ex) => h.includes(ex))
    );
    if (partial !== -1) return partial;
  }
  return -1;
}

function isTotalRowLabel(value: string): boolean {
  const norm = value.trim().toLowerCase();
  return (
    norm === "итого" ||
    norm === "всего" ||
    norm === "total" ||
    norm === "all" ||
    norm.startsWith("итого:") ||
    norm.startsWith("total:")
  );
}

/**
 * Парсер выгрузки Meta Ads Manager (RU / EN).
 * Поддерживает BOM, CRLF/LF, запятую/точку с запятой/табуляцию и двойные кавычки.
 */
export function parseMetaAdsCsv(csvText: string): MetaAdsCsvParseResult {
  const warnings: string[] = [];
  const cleaned = csvText.replace(/^\uFEFF/, "").trim();
  if (!cleaned) {
    return {
      rows: [],
      warnings: ["CSV-текст пустой. Загрузите файл или вставьте строки из Meta Ads Manager."],
      detectedCurrency: "KZT",
    };
  }

  const firstLine = cleaned.split(/\r?\n/, 1)[0] || "";
  const delimiter = detectCsvDelimiter(firstLine);
  const matrix = parseCsvMatrix(cleaned, delimiter);

  if (matrix.length < 2) {
    return {
      rows: [],
      warnings: ["В CSV найдена только строка заголовков или менее двух строк."],
      detectedCurrency: "KZT",
    };
  }

  const headers = matrix[0].map(normalizeHeader);

  const campaignIdx = findColumnIndex(headers, [
    "campaign name",
    "название кампании",
    "кампания",
    "campaign",
  ]);
  const adIdx = findColumnIndex(headers, [
    "ad name",
    "название объявления",
    "объявление",
    "креатив",
    "ad set name",
    "название группы объявлений",
  ]);
  const spendIdx = findColumnIndex(headers, [
    "amount spent (kzt)",
    "amount spent (usd)",
    "amount spent",
    "потраченная сумма",
    "расход",
    "затраты",
    "spend",
  ]);
  const impressionsIdx = findColumnIndex(headers, ["impressions", "показы"], COST_HEADER_EXCLUDES);
  const clicksIdx = findColumnIndex(
    headers,
    [
      "link clicks",
      "клики по ссылке",
      "clicks (all)",
      "клики (все)",
      "clicks",
      "клики",
    ],
    COST_HEADER_EXCLUDES
  );
  const leadsIdx = findColumnIndex(
    headers,
    [
      "results",
      "результаты",
      "leads",
      "лиды",
      "заявки",
      "on-facebook leads",
      "messaging conversations started",
      "начатые переписки",
    ],
    COST_HEADER_EXCLUDES
  );
  const frequencyIdx = findColumnIndex(headers, ["frequency", "частота"], COST_HEADER_EXCLUDES);
  const ctrIdx = findColumnIndex(
    headers,
    [
      "ctr (link click-through rate)",
      "ctr (all)",
      "ctr",
      "кликабельность",
    ],
    COST_HEADER_EXCLUDES
  );

  if (spendIdx === -1) {
    return {
      rows: [],
      warnings: [
        "Не найдена колонка расхода («Amount spent» / «Потраченная сумма» / «Расход»).",
      ],
      detectedCurrency: "KZT",
    };
  }

  const spendHeader = headers[spendIdx] || "";
  const detectedCurrency: MetaAdsCurrency =
    spendHeader.includes("usd") || spendHeader.includes("$") ? "USD" : "KZT";

  if (leadsIdx === -1) {
    warnings.push(
      "Колонка результатов («Results» / «Лиды» / «Результаты») не найдена — число лидов принято равным 0."
    );
  }
  if (impressionsIdx === -1) {
    warnings.push("Колонка показов («Impressions» / «Показы») не найдена.");
  }

  const dataRows = matrix.slice(1);
  if (dataRows.length > MAX_CSV_ROWS) {
    warnings.push(
      `Файл содержит ${dataRows.length} строк — для стабильного отчёта обработаны первые ${MAX_CSV_ROWS}.`
    );
  }

  const rawRows: MetaAdRow[] = [];
  let skippedTotals = 0;

  for (let i = 0; i < Math.min(dataRows.length, MAX_CSV_ROWS); i++) {
    const cells = dataRows[i];
    const campaignName = campaignIdx !== -1 ? (cells[campaignIdx] || "").trim() : "";
    const adName = adIdx !== -1 ? (cells[adIdx] || "").trim() : "";

    const spend = parseLocaleNumber(cells[spendIdx]);
    const impressions = impressionsIdx !== -1 ? Math.round(parseLocaleNumber(cells[impressionsIdx])) : 0;
    const clicks = clicksIdx !== -1 ? Math.round(parseLocaleNumber(cells[clicksIdx])) : 0;
    const leads = leadsIdx !== -1 ? Math.round(parseLocaleNumber(cells[leadsIdx])) : 0;
    const frequency =
      frequencyIdx !== -1 && (cells[frequencyIdx] || "").trim()
        ? parseLocaleNumber(cells[frequencyIdx], { isDecimalMetric: true })
        : null;
    const ctrPct =
      ctrIdx !== -1 && (cells[ctrIdx] || "").trim()
        ? parseLocaleNumber(cells[ctrIdx], { isDecimalMetric: true })
        : null;

    if (spend === 0 && impressions === 0 && leads === 0) {
      continue;
    }

    // Итоговые строки Meta Ads Manager обычно не содержат названий или помечены как «Итого / Total».
    if (
      (!campaignName && !adName) ||
      isTotalRowLabel(campaignName) ||
      isTotalRowLabel(adName)
    ) {
      skippedTotals++;
      continue;
    }

    const fallbackName = adName || campaignName || `Объявление ${i + 1}`;
    rawRows.push({
      id: `csv-${i + 1}`,
      campaignName: campaignName || "Без кампании",
      adName: fallbackName,
      spend,
      impressions,
      clicks,
      leads,
      frequency: frequency && frequency > 0 ? frequency : null,
      ctrPct: ctrPct && ctrPct > 0 ? ctrPct : null,
      cpl: leads > 0 ? spend / leads : null,
    });
  }

  if (skippedTotals > 0) {
    warnings.push(`Пропущено итоговых или безымянных строк: ${skippedTotals}.`);
  }
  if (rawRows.length === 0) {
    warnings.push("Не удалось извлечь ни одной рабочей строки с расходом или показами.");
  }

  return { rows: rawRows, warnings, detectedCurrency };
}

/** Безопасный маппинг массива креативов из ответа `/api/analytics/overview` (cool-traffic-mvp). */
export function mapCoolTrafficCreativesToRows(items: unknown[]): MetaAdRow[] {
  if (!Array.isArray(items)) return [];
  const rows: MetaAdRow[] = [];

  for (let i = 0; i < Math.min(items.length, MAX_CSV_ROWS); i++) {
    const raw = items[i];
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;

    const toNum = (v: unknown): number => {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
      if (typeof v === "string") return parseLocaleNumber(v);
      return 0;
    };

    const spend = toNum(rec.spend);
    const impressions = Math.round(toNum(rec.impressions));
    const clicks = Math.round(toNum(rec.clicks));
    const leads = Math.round(toNum(rec.leads));
    if (spend === 0 && impressions === 0 && leads === 0) continue;

    const adName =
      typeof rec.ad_name === "string" && rec.ad_name.trim()
        ? rec.ad_name.trim()
        : typeof rec.ad_id === "string" && rec.ad_id.trim()
          ? rec.ad_id.trim()
          : `Объявление ${i + 1}`;
    const campaignName =
      typeof rec.campaign_name === "string" && rec.campaign_name.trim()
        ? rec.campaign_name.trim()
        : typeof rec.project_name === "string" && rec.project_name.trim()
          ? rec.project_name.trim()
          : "Подключённый кабинет";

    const cplRaw = toNum(rec.cpl);
    const frequencyRaw = toNum(rec.frequency);
    const ctrRaw = toNum(rec.ctr);

    rows.push({
      id: typeof rec.ad_id === "string" && rec.ad_id.trim() ? rec.ad_id.trim() : `ct-${i + 1}`,
      campaignName,
      adName,
      spend,
      impressions,
      clicks,
      leads,
      frequency: frequencyRaw > 0 ? frequencyRaw : null,
      ctrPct: ctrRaw > 0 ? ctrRaw : null,
      cpl: cplRaw > 0 ? cplRaw : leads > 0 ? spend / leads : null,
    });
  }

  return rows;
}

/** 3 готовых демо-пресета под Казахстан для мгновенной презентации аудита клиенту. */
export const META_AUDIT_PRESETS: MetaAuditPreset[] = [
  {
    id: "dental-almaty",
    label: "Стоматология Алматы",
    clientName: "SmileLab Clinic",
    niche: "Стоматология (имплантация и виниры)",
    periodLabel: "Последние 30 дней",
    targetCplKzt: 3500,
    currency: "KZT",
    rows: [
      {
        id: "d-1",
        campaignName: "Имплантация Алматы · WhatsApp",
        adName: "Reels «Имплант за 1 день» · врач в кадре",
        spend: 128000,
        impressions: 64500,
        clicks: 1420,
        leads: 52,
        frequency: 2.1,
      },
      {
        id: "d-2",
        campaignName: "Имплантация Алматы · WhatsApp",
        adName: "Статика «Акция до конца месяца»",
        spend: 74000,
        impressions: 38200,
        clicks: 245,
        leads: 0,
        frequency: 2.8,
      },
      {
        id: "d-3",
        campaignName: "Виниры Алматы · Лид-форма",
        adName: "Карусель «До / После» 5 кейсов",
        spend: 112000,
        impressions: 51000,
        clicks: 980,
        leads: 39,
        frequency: 2.4,
      },
      {
        id: "d-4",
        campaignName: "Виниры Алматы · Лид-форма",
        adName: "Баннер «Улыбка мечты» · широкая",
        spend: 118000,
        impressions: 42300,
        clicks: 310,
        leads: 14,
        frequency: 4.6,
      },
      {
        id: "d-5",
        campaignName: "Ретаргет Алматы",
        adName: "Отзыв пациентки 60 сек",
        spend: 68000,
        impressions: 15800,
        clicks: 190,
        leads: 9,
        frequency: 4.3,
      },
      {
        id: "d-6",
        campaignName: "Брекеты Алматы · Тест",
        adName: "Видео-оффер «Рассрочка 0-0-12»",
        spend: 59000,
        impressions: 29400,
        clicks: 420,
        leads: 17,
        frequency: 1.9,
      },
      {
        id: "d-7",
        campaignName: "Брекеты Алматы · Тест",
        adName: "Статика стоковое фото · тест 2",
        spend: 61000,
        impressions: 31200,
        clicks: 170,
        leads: 4,
        frequency: 2.6,
      },
    ],
  },
  {
    id: "online-school",
    label: "Онлайн-школа",
    clientName: "ProSkill Academy",
    niche: "Онлайн-образование (вебинар + лид-форма)",
    periodLabel: "Последние 30 дней",
    targetCplKzt: 1800,
    currency: "KZT",
    rows: [
      {
        id: "s-1",
        campaignName: "Вебинар · Холодная",
        adName: "Reels «3 ошибки на старте»",
        spend: 76000,
        impressions: 62000,
        clicks: 1380,
        leads: 58,
        frequency: 1.8,
      },
      {
        id: "s-2",
        campaignName: "Вебинар · Холодная",
        adName: "Статика «Бесплатный эфир» синий фон",
        spend: 42000,
        impressions: 28000,
        clicks: 165,
        leads: 9,
        frequency: 2.9,
      },
      {
        id: "s-3",
        campaignName: "Вебинар · Холодная",
        adName: "Сторис с таймером · текст",
        spend: 31000,
        impressions: 19200,
        clicks: 118,
        leads: 0,
        frequency: 2.2,
      },
      {
        id: "s-4",
        campaignName: "Курс · Лид-форма",
        adName: "Кейс ученика «+400 тыс. ₸ за месяц»",
        spend: 64000,
        impressions: 44100,
        clicks: 920,
        leads: 41,
        frequency: 2.0,
      },
      {
        id: "s-5",
        campaignName: "Курс · Лид-форма",
        adName: "Баннер с программой курса",
        spend: 45000,
        impressions: 23500,
        clicks: 210,
        leads: 14,
        frequency: 3.1,
      },
      {
        id: "s-6",
        campaignName: "Дожим вебинара",
        adName: "Видео «Осталось 5 мест»",
        spend: 32000,
        impressions: 11400,
        clicks: 195,
        leads: 16,
        frequency: 3.4,
      },
    ],
  },
  {
    id: "beauty-salon",
    label: "Салон красоты",
    clientName: "Aura Beauty Studio",
    niche: "Салон красоты (лазерная эпиляция и уход)",
    periodLabel: "Последние 30 дней",
    targetCplKzt: 2200,
    currency: "KZT",
    rows: [
      {
        id: "b-1",
        campaignName: "Лазер Астана · WhatsApp",
        adName: "Reels обзор аппарата + результат",
        spend: 115000,
        impressions: 71000,
        clicks: 1520,
        leads: 64,
        frequency: 2.3,
      },
      {
        id: "b-2",
        campaignName: "Лазер Астана · WhatsApp",
        adName: "Прайс-лист на картинке",
        spend: 69000,
        impressions: 35600,
        clicks: 220,
        leads: 11,
        frequency: 3.8,
      },
      {
        id: "b-3",
        campaignName: "Комплекс уход · Лид-форма",
        adName: "Видео «Первый визит со скидкой»",
        spend: 94000,
        impressions: 54000,
        clicks: 1090,
        leads: 47,
        frequency: 2.2,
      },
      {
        id: "b-4",
        campaignName: "Комплекс уход · Лид-форма",
        adName: "Статика логотип + телефон",
        spend: 58000,
        impressions: 29800,
        clicks: 140,
        leads: 0,
        frequency: 2.7,
      },
      {
        id: "b-5",
        campaignName: "Брови и ресницы · Тест",
        adName: "Сравнение до/после с крупным планом",
        spend: 72000,
        impressions: 39000,
        clicks: 690,
        leads: 31,
        frequency: 2.1,
      },
      {
        id: "b-6",
        campaignName: "Ретаргет подписчики",
        adName: "Сторис-оффер «Окошки на неделю»",
        spend: 72000,
        impressions: 16200,
        clicks: 260,
        leads: 18,
        frequency: 4.5,
      },
    ],
  },
];

function computeGrade(score: number): { grade: "A" | "B" | "C" | "D"; label: string } {
  if (score >= 80) {
    return { grade: "A", label: "Сильный кабинет, готов к масштабированию" };
  }
  if (score >= 60) {
    return { grade: "B", label: "Рабочая база, есть утечки бюджета" };
  }
  if (score >= 40) {
    return { grade: "C", label: "Высокий слив, нужна срочная пересборка" };
  }
  return { grade: "D", label: "Критическая утечка бюджета" };
}

/**
 * Детерминированный расчёт аудита рекламного кабинета Meta Ads.
 * Возвращает оценку здоровья, сумму прямого слива в тенге, списки на отключение/масштабирование,
 * план правок на 7 дней, рекомендованный тариф и чистый текст для WhatsApp/Telegram.
 */
export function runMetaAdsAudit(input: MetaAdsAuditInput): MetaAdsAuditReport {
  const targetCplKzt = Math.max(100, Math.round(input.targetCplKzt || 2500));
  const usdToKztRate = Math.max(1, Number.isFinite(input.usdToKztRate) ? input.usdToKztRate : 500);
  const multiplier = input.currency === "USD" ? usdToKztRate : 1;
  const clientName = input.clientName.trim() || "Клиент";
  const niche = input.niche.trim() || "Услуги / малый бизнес";
  const periodLabel = input.periodLabel.trim() || "Последние 30 дней";
  const managerName = (input.managerName || "").trim();
  const brandName = input.clientBrand || "maydi";

  const auditedRows: AuditedMetaAdRow[] = input.rows.map((row) => {
    const spendKzt = Math.max(0, row.spend) * multiplier;
    const impressions = Math.max(0, Math.round(row.impressions));
    const clicks = Math.max(0, Math.round(row.clicks));
    const leads = Math.max(0, Math.round(row.leads));
    const frequency =
      typeof row.frequency === "number" && Number.isFinite(row.frequency) && row.frequency > 0
        ? row.frequency
        : null;
    const ctrPct =
      typeof row.ctrPct === "number" && Number.isFinite(row.ctrPct) && row.ctrPct > 0
        ? row.ctrPct
        : impressions > 0
          ? (clicks / impressions) * 100
          : null;
    const cplKzt = leads > 0 ? spendKzt / leads : null;

    const reasons: string[] = [];
    let verdict: MetaAdVerdict = "ok";
    let wastedSpendKzt = 0;
    let action = "Оставить в наблюдении";

    const noLeadsWaste = leads === 0 && spendKzt >= targetCplKzt;
    const expensiveLeadsWaste = leads > 0 && cplKzt !== null && cplKzt > targetCplKzt * 1.5;
    const highFreq = frequency !== null && frequency >= 3.5;
    const lowCtr = impressions >= 1000 && ctrPct !== null && ctrPct < 0.8;
    const slightlyExpensive =
      leads > 0 && cplKzt !== null && cplKzt > targetCplKzt * 1.15 && !expensiveLeadsWaste;
    const earlyNoLeads = leads === 0 && spendKzt > 0 && !noLeadsWaste;

    if (noLeadsWaste) {
      verdict = "waste";
      wastedSpendKzt = spendKzt;
      reasons.push(`0 лидов при расходе ${formatKzt(spendKzt)}`);
      action = "Выключить сегодня";
    } else if (expensiveLeadsWaste) {
      verdict = "waste";
      wastedSpendKzt = Math.max(0, spendKzt - leads * targetCplKzt);
      const ratio = (cplKzt! / targetCplKzt).toFixed(1).replace(".", ",");
      reasons.push(`CPL ${formatKzt(cplKzt)} (выше целевого в ${ratio} раза)`);
      action = "Остановить или пересобрать оффер";
    }

    if (highFreq) {
      reasons.push(`Выгорание: частота ${frequency!.toFixed(1).replace(".", ",")}`);
      if (verdict === "ok") {
        verdict = "warning";
        action = "Обновить креатив / расширить аудиторию";
      }
    }
    if (lowCtr) {
      reasons.push(`Слабый CTR ${formatPct(ctrPct)}`);
      if (verdict === "ok") {
        verdict = "warning";
        action = "Заменить первый кадр и заголовок";
      }
    }
    if (slightlyExpensive) {
      reasons.push(`CPL ${formatKzt(cplKzt)} выше целевого ${formatKzt(targetCplKzt)}`);
      if (verdict === "ok") {
        verdict = "warning";
        action = "Срезать слабые плейсменты и протестировать новый хук";
      }
    }
    if (earlyNoLeads) {
      reasons.push(`Пока 0 лидов (расход ${formatKzt(spendKzt)})`);
      if (verdict === "ok") {
        verdict = "warning";
        action = "Ограничить тест до 1,2× целевого CPL";
      }
    }

    if (
      verdict === "ok" &&
      leads >= 3 &&
      cplKzt !== null &&
      cplKzt <= targetCplKzt &&
      (frequency === null || frequency < 3.5)
    ) {
      verdict = "winner";
      reasons.push(`CPL ${formatKzt(cplKzt)} в цели · ${leads} лидов`);
      action = "Масштабировать +20–30% бюджета";
    } else if (verdict === "ok") {
      reasons.push("Показатели в пределах нормы");
    }

    return {
      ...row,
      impressions,
      clicks,
      leads,
      spendKzt,
      cplKzt,
      ctrPct,
      frequency,
      verdict,
      wastedSpendKzt,
      reasons,
      action,
    };
  });

  const totalSpendKzt = auditedRows.reduce((sum, r) => sum + r.spendKzt, 0);
  const totalLeads = auditedRows.reduce((sum, r) => sum + r.leads, 0);
  const totalImpressions = auditedRows.reduce((sum, r) => sum + r.impressions, 0);
  const totalClicks = auditedRows.reduce((sum, r) => sum + r.clicks, 0);
  const avgCplKzt = totalLeads > 0 ? totalSpendKzt / totalLeads : null;
  const avgCtrPct = totalImpressions > 0 ? (totalClicks / totalImpressions) * 100 : null;

  const freqRows = auditedRows.filter((r) => r.frequency !== null);
  const avgFrequency =
    freqRows.length > 0
      ? freqRows.reduce((sum, r) => sum + (r.frequency || 0), 0) / freqRows.length
      : null;

  const wastedSpendKzt = auditedRows.reduce((sum, r) => sum + r.wastedSpendKzt, 0);
  const wastedSharePct = totalSpendKzt > 0 ? Math.min(100, (wastedSpendKzt / totalSpendKzt) * 100) : 0;
  const potentialExtraLeads = targetCplKzt > 0 ? Math.floor(wastedSpendKzt / targetCplKzt) : 0;

  // Расчёт оценки здоровья кабинета (0..100).
  let healthScore = 0;
  if (auditedRows.length > 0) {
    let score = 100;
    // Штраф за долю слива (до -45 баллов).
    score -= Math.min(45, wastedSharePct * 1.15);

    // Штраф за превышение среднего CPL над целевым (до -25 баллов).
    if (avgCplKzt === null) {
      if (totalSpendKzt > 0) score -= 25;
    } else if (avgCplKzt > targetCplKzt) {
      const overRatio = (avgCplKzt - targetCplKzt) / targetCplKzt;
      score -= Math.min(25, overRatio * 35);
    }

    // Штраф за низкий CTR (до -15 баллов).
    if (avgCtrPct !== null && avgCtrPct < 1.0 && totalImpressions >= 1000) {
      score -= Math.min(15, (1.0 - avgCtrPct) * 20);
    }

    // Штраф за выгорание аудитории (до -15 баллов).
    const burnoutCount = auditedRows.filter((r) => r.frequency !== null && r.frequency >= 3.5).length;
    if (avgFrequency !== null && avgFrequency >= 3.2) {
      score -= Math.min(10, (avgFrequency - 3.0) * 6);
    }
    if (burnoutCount >= 2) {
      score -= Math.min(8, burnoutCount * 3);
    } else if (burnoutCount === 1) {
      score -= 3;
    }

    healthScore = Math.max(10, Math.min(98, Math.round(score)));
  }

  const { grade, label: gradeLabel } = computeGrade(healthScore);

  const killList = auditedRows
    .filter((r) => r.verdict === "waste")
    .sort((a, b) => b.wastedSpendKzt - a.wastedSpendKzt || b.spendKzt - a.spendKzt)
    .slice(0, 5);

  const scaleList = auditedRows
    .filter((r) => r.verdict === "winner")
    .sort((a, b) => (a.cplKzt ?? Infinity) - (b.cplKzt ?? Infinity))
    .slice(0, 5);

  // Формирование ключевых находок.
  const findings: AuditFinding[] = [];
  const zeroLeadRows = auditedRows.filter((r) => r.leads === 0 && r.spendKzt >= targetCplKzt);
  if (zeroLeadRows.length > 0) {
    const sum = zeroLeadRows.reduce((acc, r) => acc + r.spendKzt, 0);
    findings.push({
      severity: "critical",
      title: `Объявления с нулевыми заявками (${zeroLeadRows.length} шт.)`,
      detail: `Потрачено ${formatKzt(sum)} без единого лида. Отключение вернёт эти деньги в рабочие связки.`,
      impactKzt: sum,
    });
  }

  const expensiveRows = auditedRows.filter(
    (r) => r.leads > 0 && r.cplKzt !== null && r.cplKzt > targetCplKzt * 1.5
  );
  if (expensiveRows.length > 0) {
    const sum = expensiveRows.reduce((acc, r) => acc + r.wastedSpendKzt, 0);
    findings.push({
      severity: "critical",
      title: `Переплата за лид выше 1,5× цели (${expensiveRows.length} шт.)`,
      detail: `На перегретых объявлениях переплачено ${formatKzt(sum)} относительно целевого CPL ${formatKzt(targetCplKzt)}.`,
      impactKzt: sum,
    });
  }

  const burnoutRows = auditedRows.filter((r) => r.frequency !== null && r.frequency >= 3.5);
  if (burnoutRows.length > 0) {
    findings.push({
      severity: "warning",
      title: `Выгорание аудитории (${burnoutRows.length} шт. с частотой ≥ 3,5)`,
      detail: "Одна и та же аудитория видит рекламу слишком часто — растут цена показа и отторжение оффера.",
      impactKzt: Math.round(burnoutRows.reduce((acc, r) => acc + r.spendKzt * 0.2, 0)),
    });
  }

  const lowCtrRows = auditedRows.filter(
    (r) => r.impressions >= 1000 && r.ctrPct !== null && r.ctrPct < 0.8
  );
  if (lowCtrRows.length > 0) {
    findings.push({
      severity: "warning",
      title: `Слабая кликабельность (${lowCtrRows.length} шт. с CTR < 0,8%)`,
      detail: "Креативы не цепляют внимание в первые секунды — требуется обновление первых кадров и заголовков.",
      impactKzt: 0,
    });
  }

  if (scaleList.length > 0) {
    findings.push({
      severity: "info",
      title: `Есть сильные связки для масштабирования (${scaleList.length} шт.)`,
      detail: `Лучшие объявления дают лид по ${formatKzt(scaleList[0].cplKzt)} и готовы к плавному росту бюджета на 20–30%.`,
      impactKzt: 0,
    });
  }

  // План правок на 7 дней.
  const actionPlan7Days: AuditActionDay[] = [
    {
      dayLabel: "День 1",
      title: "Остановка прямых утечек бюджета",
      detail:
        killList.length > 0
          ? `Отключить ${killList.length} проблемных объявлений и освободить ${formatKzt(wastedSpendKzt)} в текущем цикле.`
          : "Закрепить жёсткий стоп-лосс: авто-пауза связок без лидов при расходе 1,5× целевого CPL.",
    },
    {
      dayLabel: "День 2–3",
      title: "Масштабирование победителей и свежие креативы",
      detail:
        scaleList.length > 0
          ? `Повысить бюджет на ${scaleList.length} рабочих связках на +20–30% и заменить выгоревшие баннеры (частота ≥ 3,5) новыми видео-хуками.`
          : "Запустить 3–4 свежих видео-креатива под главную боль ниши с тестом по 1 целевому CPL на объявление.",
    },
    {
      dayLabel: "День 4–5",
      title: "Связка рекламы с WhatsApp, CRM и квалификацией",
      detail:
        "Настроить передачу реальных продаж и квалифицированных заявок обратно в Meta, чтобы алгоритм искал покупателей, а не дешёвые клики.",
    },
    {
      dayLabel: "День 6–7",
      title: "Ежедневный контроль CPL и алерты",
      detail:
        "Включить ежедневную сводку по расходу и цене лида, плюс мгновенные уведомления при скачке CPL или остановке заявок больше суток.",
    },
  ];

  // Авто-подбор тарифа maydi по воронке.
  const isAgencyFull =
    totalSpendKzt >= AGENCY_SPEND_THRESHOLD_KZT || wastedSpendKzt >= AGENCY_WASTE_THRESHOLD_KZT;

  const recommendedOffer: RecommendedOffer = isAgencyFull
    ? {
        tier: "agency_full",
        title: "Система продаж с рекламы maydi",
        priceRange: "от 350 000 ₸ / мес",
        rationale: `При бюджете ${formatKzt(totalSpendKzt)} и потерях ${formatKzt(wastedSpendKzt)} выгоднее забрать весь контур под ключ: реклама + AI-обработка заявок + сквозная аналитика до оплаты.`,
        bullets: [
          "Ведение Meta Ads с еженедельной чисткой слива и обновлением креативов",
          "Сквозная аналитика до реальной продажи и передача квалифицированных событий в Meta",
          "AI-продавец в WhatsApp/Instagram для мгновенного ответа и дожима лидов",
          "Автоматическая отчётность и контроль CPL с алертами в Telegram",
        ],
        cta: "Обсудить внедрение под ключ (разбор 20 минут)",
      }
    : {
        tier: "ai_targetolog",
        title: "Тариф «ИИ-таргетолог» для самостоятельного запуска",
        priceRange: "150 000 – 250 000 ₸ (разово)",
        rationale: `При текущем бюджете ${formatKzt(totalSpendKzt)} оптимально быстро выстроить систему своими руками с ИИ-аудитом, готовыми шаблонами связок и обучением.`,
        bullets: [
          "Настройка ИИ-помощника для анализа кабинета и поиска точек роста",
          "Готовые регламенты разбора креативов, офферов и отчётов",
          "Коннектор данных рекламного кабинета и шаблон РНП",
          "Обучение владельца или маркетолога за 2 практические сессии",
        ],
        cta: "Забронировать настройку «ИИ-таргетолог»",
      };

  // Чистый текст для WhatsApp / Telegram строго без Markdown.
  const killLines =
    killList.length > 0
      ? killList.map(
          (r, idx) =>
            `${idx + 1}. ${r.adName} — расход ${formatKzt(r.spendKzt)}, лидов: ${r.leads}, слив: ${formatKzt(r.wastedSpendKzt)}`
        )
      : ["Критичных объявлений на отключение не обнаружено."];

  const scaleLines =
    scaleList.length > 0
      ? scaleList.map(
          (r, idx) =>
            `${idx + 1}. ${r.adName} — ${r.leads} лидов по ${formatKzt(r.cplKzt)}`
        )
      : ["Явных связок-победителей пока нет — нужен свежий тест креативов."];

  const messengerSummary = [
    `Экспресс-аудит Meta Ads для ${clientName}`,
    `Ниша: ${niche} | Период: ${periodLabel}`,
    "",
    `Оценка здоровья кабинета: ${healthScore} из 100 (грейд ${grade})`,
    `Потрачено: ${formatKzt(totalSpendKzt)} | Лидов: ${totalLeads}`,
    `Средний CPL: ${formatKzt(avgCplKzt)} (цель: ${formatKzt(targetCplKzt)})`,
    `Прямой слив бюджета: ${formatKzt(wastedSpendKzt)} (${formatPct(wastedSharePct)})`,
    potentialExtraLeads > 0
      ? `Потенциал роста за тот же бюджет: +${potentialExtraLeads} лидов`
      : "",
    "",
    "Что выключить сегодня:",
    ...killLines,
    "",
    "Что масштабировать:",
    ...scaleLines,
    "",
    ...(input.clientBrand
      ? []
      : [
          `Рекомендуемый шаг: ${recommendedOffer.title} (${recommendedOffer.priceRange}).`,
          recommendedOffer.cta,
        ]),
    managerName ? `С уважением, ${managerName} · ${brandName}` : `Команда ${brandName}`,
  ]
    .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
    .join("\n")
    .trim();

  return {
    clientName,
    niche,
    periodLabel,
    targetCplKzt,
    currency: input.currency,
    usdToKztRate,
    managerName,
    totalSpendKzt,
    totalLeads,
    totalImpressions,
    totalClicks,
    avgCplKzt,
    avgCtrPct,
    avgFrequency,
    adsCount: auditedRows.length,
    healthScore,
    grade,
    gradeLabel,
    wastedSpendKzt,
    wastedSharePct,
    potentialExtraLeads,
    rows: auditedRows,
    killList,
    scaleList,
    findings,
    actionPlan7Days,
    recommendedOffer,
    messengerSummary,
  };
}
