/** Keep in sync with agent/src/catalog.ts — admin preview of the always-on catalog. */

export type CatalogProduct = {
  id: string;
  name: string;
  aliases: string[];
  audience: string;
  format: string;
  price: string;
  notes: string;
};

export type KnowledgeDocRef = {
  filename: string;
  title?: string | null;
  textExtract: string | null;
  status?: string;
};

export const DEFAULT_CATALOG: CatalogProduct[] = [
  {
    id: "practicum",
    name: "Практикум по созданию AI-видео",
    aliases: [
      "практикум",
      "практикума",
      "практикуме",
      "ai-видео",
      "ai видео",
      "ии-видео",
      "ии видео",
      "ии-ролик",
      "ai ролик",
      "первый ролик",
      "prakticum",
    ],
    audience: "новички, блогеры, предприниматели — сделать первый AI-ролик",
    format: "онлайн, 3 дня, 2 прямых эфира + самостоятельная практика",
    price: "9 900 ₸",
    notes: "Не путать с Vibe Coding Intensive: оба могут стоить 9 900 ₸, это разные продукты.",
  },
  {
    id: "ai_creator",
    name: "AI Creator / AI Content Creator",
    aliases: [
      "ai creator",
      "ai content creator",
      "content creator",
      "креатор",
      "creator",
      "профессия креатора",
      "портфолио креатора",
    ],
    audience: "разные форматы AI-контента, портфолио, работа с заказчиками",
    format: "4 недели обучения + 3 месяца сопровождения",
    price: "299 900 ₸",
    notes: "Не смешивать с практикумом и с Vibe Coding.",
  },
  {
    id: "vibe_coding",
    name: "Vibe Coding / Junior AI Developer",
    aliases: [
      "вайбкодинг",
      "вайб кодинг",
      "vibe coding",
      "junior ai",
      "junior ai developer",
      "основной курс вайб",
      "вайбкодинг с нуля",
    ],
    audience: "без опыта программирования; сайты, боты, AI-ассистенты, агенты",
    format: "онлайн, 3 месяца обучения + 3 месяца практики",
    price: "400 000 ₸",
    notes: "Спецпредложение 200 000 ₸ называть только если оно есть в каталоге; при сомнении — менеджеру.",
  },
  {
    id: "vibe_intensive",
    name: "Vibe Coding Intensive",
    aliases: [
      "intensive",
      "интенсив",
      "интенсиве",
      "вводное занятие",
      "вводный интенсив",
      "vibe intensive",
    ],
    audience: "первое знакомство с вайбкодингом",
    format: "онлайн, каждый понедельник, около 1,5 часа",
    price: "9 900 ₸",
    notes: "Не путать с практикумом AI-видео: оба могут стоить 9 900 ₸, это разные продукты.",
  },
  {
    id: "vibe_offline",
    name: "Vibe Coding Offline",
    aliases: [
      "offline",
      "офлайн",
      "оффлайн",
      "очно",
      "очный",
      "astana hub",
      "астана хаб",
      "занятие в астане",
    ],
    audience: "очное знакомство с вайбкодингом в Астане",
    format: "Astana Hub, сб–вс, 3–4 часа, до 8 мест",
    price: "35 000 ₸",
    notes: "Ведёт Майдан.",
  },
];

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^a-zа-я0-9]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractPrice(block: string): string | null {
  const labeled = block.match(
    /(?:стоимость|цена|стоит)[^\n]{0,40}?(\d[\d\s]{2,}\d)\s*₸/i
  );
  if (labeled?.[1]) return `${labeled[1].replace(/\s+/g, " ").trim()} ₸`;
  const any = block.match(/(\d[\d\s]{2,}\d)\s*₸/);
  if (any?.[1]) return `${any[1].replace(/\s+/g, " ").trim()} ₸`;
  return null;
}

function extractFormat(block: string): string | null {
  const line = block.match(/(?:формат|длительность)[:\s—-]+([^\n]+)/i);
  return line?.[1]?.replace(/\*\*/g, "").trim() || null;
}

const DOC_BODY_SCAN_CHARS = 400;
const LOCATION_ALIASES = new Set([
  "astana hub",
  "астана хаб",
  "занятие в астане",
]);
const RU_ENDINGS = [
  "ами",
  "ями",
  "ого",
  "ему",
  "ому",
  "ыми",
  "ими",
  "ах",
  "ях",
  "ов",
  "ев",
  "ам",
  "ям",
  "ом",
  "ем",
  "ой",
  "ый",
  "ий",
  "ая",
  "ое",
  "ые",
  "ую",
  "а",
  "я",
  "у",
  "ю",
  "е",
  "ы",
  "и",
  "о",
];

function aliasHits(haystack: string, alias: string): boolean {
  const h = ` ${normalizeText(haystack)} `;
  const a = normalizeText(alias);
  if (a.length < 4) return false;
  if (h.includes(` ${a} `)) return true;
  const parts = a.split(" ");
  const last = parts[parts.length - 1] || "";
  const prefix = parts.slice(0, -1).join(" ");
  for (const ending of RU_ENDINGS) {
    const inflected = prefix ? `${prefix} ${last}${ending}` : `${a}${ending}`;
    if (h.includes(` ${inflected} `)) return true;
  }
  return false;
}

function matchProductId(text: string, catalog: CatalogProduct[]): string | null {
  const raw = (text || "").trim();
  if (!raw) return null;
  const scored: Array<{ id: string; len: number }> = [];
  for (const product of catalog) {
    let bestLen = 0;
    for (const alias of [product.name, ...product.aliases]) {
      if (aliasHits(raw, alias)) {
        bestLen = Math.max(bestLen, normalizeText(alias).length);
      }
    }
    if (bestLen > 0) scored.push({ id: product.id, len: bestLen });
  }
  const ids = new Set(scored.map((s) => s.id));
  if (ids.has("vibe_intensive") || ids.has("vibe_offline")) {
    for (let i = scored.length - 1; i >= 0; i -= 1) {
      if (scored[i].id === "vibe_coding") scored.splice(i, 1);
    }
  }
  if (scored.length !== 1) return null;
  return scored[0].id;
}

function isSchoolOverview(doc: KnowledgeDocRef): boolean {
  const blob = normalizeText(`${doc.filename} ${doc.title || ""}`);
  return blob.includes("school overview") || blob.includes("обзор") || blob.includes("school");
}

function productDocAliases(product: CatalogProduct): string[] {
  return [product.name, product.id.replace(/_/g, " "), ...product.aliases].filter(
    (alias) => !LOCATION_ALIASES.has(normalizeText(alias))
  );
}

function scoreDocForProduct(doc: KnowledgeDocRef, product: CatalogProduct): number {
  const aliases = productDocAliases(product);
  const head = `${doc.filename} ${doc.title || ""}`;
  let score = 0;
  for (const alias of aliases) {
    if (aliasHits(head, alias)) score = Math.max(score, normalizeText(alias).length);
  }
  if (score > 0) return score;
  const body = (doc.textExtract || "").slice(0, DOC_BODY_SCAN_CHARS);
  for (const alias of aliases) {
    if (aliasHits(body, alias)) score = Math.max(score, normalizeText(alias).length);
  }
  return score;
}

export function buildCatalog(knowledgeBase: string): CatalogProduct[] {
  const catalog = DEFAULT_CATALOG.map((p) => ({ ...p, aliases: [...p.aliases] }));
  const text = (knowledgeBase || "").trim();
  if (!text) return catalog;
  for (const section of text.split(/\n(?=###\s+)/)) {
    const heading = section.match(/^###\s+(.+)$/m)?.[1]?.trim();
    if (!heading) continue;
    const id = matchProductId(heading, catalog);
    const product = catalog.find((p) => p.id === id);
    if (!product) continue;
    const price = extractPrice(section);
    const format = extractFormat(section);
    if (price) product.price = price;
    if (format) product.format = format;
  }
  return catalog;
}

export function formatCatalogForPrompt(catalog: CatalogProduct[]): string {
  const lines = [
    "Каталог продуктов — единственный источник цен. Подробности программы сюда не входят.",
    "Если карточка знаний спорит с каталогом, верна цена и формат из каталога.",
    "Практикум AI-видео и Vibe Coding Intensive — разные продукты, даже если цена совпадает.",
    "",
  ];
  for (const product of catalog) {
    lines.push(`- ${product.name} [${product.id}]`);
    lines.push(`  цена: ${product.price}`);
    lines.push(`  формат: ${product.format}`);
    lines.push(`  для кого: ${product.audience}`);
    if (product.notes) lines.push(`  важно: ${product.notes}`);
  }
  return lines.join("\n");
}

export function mapDocumentProduct(
  doc: KnowledgeDocRef,
  catalog: CatalogProduct[]
): string | null {
  if (isSchoolOverview(doc)) return null;
  const ranked = catalog
    .map((product) => ({ id: product.id, score: scoreDocForProduct(doc, product) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  const top = ranked[0].score;
  const winners = ranked.filter((row) => row.score === top);
  return winners.length === 1 ? winners[0].id : null;
}
