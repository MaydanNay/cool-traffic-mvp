import {
  SERVICE_CATALOG,
  type ServiceCatalogItem,
} from "@/lib/service-catalog";

export type KpAudience = "owner" | "targetologist";
export type KpDeployment = "saas" | "dedicated";

export type KpPreset = {
  id: string;
  label: string;
  description: string;
  audience: KpAudience;
  selectedIds: string[];
};

export const KP_PRESETS: KpPreset[] = [
  {
    id: "start_sales",
    label: "Старт: AI-продавец + CRM",
    description: "Чтобы перестать терять заявки в WhatsApp и Instagram",
    audience: "owner",
    selectedIds: ["crm-attribution", "ai-seller"],
  },
  {
    id: "full_sales",
    label: "Отдел продаж под ключ",
    description: "CRM + AI-продавец 24/7 + ИИ-аудит менеджеров",
    audience: "owner",
    selectedIds: ["crm-attribution", "ai-seller", "sales-ai-audit"],
  },
  {
    id: "target_capi",
    label: "Таргетологу: Meta CAPI + Пульт рекламы",
    description: "Сквозная окупаемость в ₸, CAPI и аудит переписок",
    audience: "targetologist",
    selectedIds: ["meta-capi-analytics", "ads-control", "sales-ai-audit"],
  },
  {
    id: "full_maydi",
    label: "Полный контур maydi",
    description: "Все 4 линейки платформы в единой системе",
    audience: "owner",
    selectedIds: [
      "crm-attribution",
      "ai-seller",
      "sales-ai-audit",
      "meta-capi-analytics",
      "ads-control",
      "team-telegram-tracker",
    ],
  },
  {
    id: "corp_ai_automation",
    label: "Корпоративный ИИ + Автоматизация",
    description: "База знаний по документам, связка сервисов и портал регламентов",
    audience: "owner",
    selectedIds: [
      "corporate-ai-workspace",
      "business-automation-hub",
      "corporate-wiki-portal",
    ],
  },
  {
    id: "marketplace_ai",
    label: "Свой маркетплейс + AI-продавец",
    description: "Витрина без комиссии, единый центр чатов и автоответы 24/7",
    audience: "owner",
    selectedIds: [
      "custom-marketplace",
      "ai-seller",
      "omnichannel-support-desk",
    ],
  },
  {
    id: "team_executive_pro",
    label: "Управление командой Pro (для собственника)",
    description: "Трекер задач, сводки к планёркам и личный AI-ассистент собственника",
    audience: "owner",
    selectedIds: [
      "team-telegram-tracker",
      "executive-team-pro",
    ],
  },
  {
    id: "content_and_sales",
    label: "Контент-завод + AI-продавец",
    description: "Автопостинг в голосе бренда, обработка входящих 24/7 и CRM",
    audience: "owner",
    selectedIds: [
      "ai-content-factory",
      "ai-seller",
      "crm-attribution",
    ],
  },
];

export type KpInput = {
  companyName?: string;
  contactName?: string;
  niche?: string;
  audience: KpAudience;
  deployment: KpDeployment;
  selectedIds: string[];
  priceText?: string;
  managerName?: string;
  extraNote?: string;
};

export type BuiltKp = {
  selectedItems: ServiceCatalogItem[];
  estimatedSetup: string;
  headline: string;
  intro: string;
  deploymentLabel: string;
  requirements: string[];
  outcomes: string[];
  launchSteps: string[];
  messengerText: string;
  markdownText: string;
};

export function estimateSetupRange(items: ServiceCatalogItem[]): string {
  if (items.length === 0) return "Не выбрано";
  if (items.length === 1) return items[0].setupTime;
  let [from, to] = items.length <= 3 ? [1, 3] : [2, 5];
  // Связка не запустится раньше самого долгого модуля
  for (const { setupTime } of items) {
    const days = (setupTime.match(/\d+/g) ?? []).map(Number);
    from = Math.max(from, days[0] ?? 0);
    to = Math.max(to, days.at(-1) ?? 0);
  }
  return `${from}–${to} ${to < 5 ? "дня" : "дней"}`;
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function stripPlain(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/^#{1,6}\s*/gm, "")
    .trim();
}

export function buildPersonalKp(input: KpInput): BuiltKp {
  const selectedSet = new Set(input.selectedIds);
  const selectedItems = SERVICE_CATALOG.filter((item) => selectedSet.has(item.id));
  const estimatedSetup = estimateSetupRange(selectedItems);

  const company = (input.companyName || "").trim();
  const contact = (input.contactName || "").trim();
  const niche = (input.niche || "").trim();
  const priceText = (input.priceText || "").trim();
  const managerName = (input.managerName || "").trim();
  const extraNote = (input.extraNote || "").trim();

  const deploymentLabel =
    input.deployment === "dedicated"
      ? "Выделенный сервер / контур (Dedicated)"
      : "Облако SaaS с изоляцией данных";

  const headline = company
    ? `Персональное предложение maydi для «${company}»`
    : "Персональное коммерческое предложение maydi";

  const introBase =
    input.audience === "targetologist"
      ? "Подобранная связка для прозрачной окупаемости рекламы в ₸, передачи квалифицированных лидов и покупок в Meta CAPI и защиты трафика от потерь в отделе продаж."
      : "Подобранная модульная связка maydi: вы подключаете только нужные модули, перестаёте терять заявки в мессенджерах и видите честную картину продаж и рекламы в ₸.";
  const intro = niche ? `${introBase} Адаптация под нишу: ${niche}.` : introBase;

  const requirements = dedupeStrings(
    selectedItems.flatMap((item) => item.clientRequirements)
  );
  const outcomes = dedupeStrings(
    selectedItems.map((item) => item.expectedOutcome)
  );

  const launchSteps = [
    "Фиксируем выбранные модули, каналы и этапы воронки под ваш бизнес.",
    "Подключаем интеграции, настраиваем сценарии и проводим безопасный тестовый прогон.",
    "Переводим систему в боевой режим и передаём короткую инструкцию команде.",
  ];

  // Чистый текст для WhatsApp / Telegram (строго без Markdown-символов **, #, [text](url))
  const msgLines: string[] = [];
  msgLines.push(contact ? `Здравствуйте, ${contact}!` : "Здравствуйте!");
  msgLines.push(
    company
      ? `Собрали для «${company}» персональную связку maydi${niche ? ` (${niche})` : ""}:`
      : `Собрали персональную связку maydi${niche ? ` (${niche})` : ""}:`
  );
  msgLines.push("");

  if (selectedItems.length === 0) {
    msgLines.push("Модули пока не выбраны — отметим нужные решения после короткого созвона.");
  } else {
    selectedItems.forEach((item, idx) => {
      msgLines.push(`${idx + 1}. ${stripPlain(item.title)} (запуск: ${item.setupTime})`);
      msgLines.push(`   ${stripPlain(item.expectedOutcome)}`);
    });
  }

  msgLines.push("");
  msgLines.push(`Ориентировочный запуск: ${estimatedSetup}`);
  msgLines.push(`Формат: ${deploymentLabel}`);
  if (priceText) {
    msgLines.push(`Условия / стоимость: ${stripPlain(priceText)}`);
  }
  if (extraNote) {
    msgLines.push(`Дополнительно: ${stripPlain(extraNote)}`);
  }
  msgLines.push("");
  msgLines.push("Подтвердите, если удобно короткое 20-минутное демо — покажем на живом примере.");
  if (managerName) {
    msgLines.push(`С уважением, ${managerName}, maydi`);
  }

  // Полное структурированное КП в Markdown
  const mdLines: string[] = [
    `# ${headline}`,
    "",
    intro,
    "",
    `- **Формат подключения:** ${deploymentLabel}`,
    `- **Ориентировочный срок запуска:** ${estimatedSetup}`,
  ];
  if (contact) mdLines.push(`- **Контакт:** ${contact}`);
  if (niche) mdLines.push(`- **Ниша / проект:** ${niche}`);
  if (priceText) mdLines.push(`- **Стоимость / условия:** ${priceText}`);

  mdLines.push("", "## Выбранные модули", "");
  if (selectedItems.length === 0) {
    mdLines.push("Модули пока не выбраны.");
  } else {
    for (const item of selectedItems) {
      mdLines.push(`### ${item.title}`);
      mdLines.push(`- **Категория:** ${item.categoryLabel}`);
      mdLines.push(`- **Срок запуска:** ${item.setupTime}`);
      mdLines.push(`- **Результат:** ${item.expectedOutcome}`);
      for (const feat of item.features) {
        mdLines.push(`  - ${feat}`);
      }
      mdLines.push("");
    }
  }

  if (requirements.length > 0) {
    mdLines.push("## Что потребуется для старта", "");
    for (const req of requirements) {
      mdLines.push(`- ${req}`);
    }
    mdLines.push("");
  }

  mdLines.push("## Как проходит запуск", "");
  launchSteps.forEach((step, idx) => {
    mdLines.push(`${idx + 1}. ${step}`);
  });

  if (extraNote) {
    mdLines.push("", "## Комментарий", "", extraNote);
  }
  if (managerName) {
    mdLines.push("", `— ${managerName}, команда maydi`);
  }

  return {
    selectedItems,
    estimatedSetup,
    headline,
    intro,
    deploymentLabel,
    requirements,
    outcomes,
    launchSteps,
    messengerText: msgLines.join("\n"),
    markdownText: mdLines.join("\n"),
  };
}
