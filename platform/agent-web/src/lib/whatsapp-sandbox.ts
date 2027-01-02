export type SandboxStage = "new" | "in_progress" | "qualified";

export type SandboxDemoStep = {
  user: string;
  assistant: string;
  qualified?: boolean;
  qualificationReason?: string;
};

export type SandboxAdPreset = {
  id: string;
  label: string;
  adId: string;
  campaignId: string;
  ctwaClid: string;
  adHeadline: string;
  phone: string;
  demoSteps: SandboxDemoStep[];
};

export const SANDBOX_AD_PRESETS: SandboxAdPreset[] = [
  {
    id: "clinic_almaty",
    label: "Клиника · Алматы",
    adId: "12021984001122",
    campaignId: "12021984000100",
    ctwaClid: "ctwa_sandbox_clinic_almaty_001",
    adHeadline: "AI-продавец для клиник: ответ за 5 секунд 24/7",
    phone: "+7 701 555 12 34",
    demoSteps: [
      {
        user: "Здравствуйте! Увидел рекламу про AI-продавца для клиники.",
        assistant:
          "Здравствуйте! Подскажите, сколько примерно заявок приходит в WhatsApp и Instagram в день?",
      },
      {
        user: "Около 40 обращений в день, часть пишет вечером после 20:00 — администраторы не успевают.",
        assistant:
          "Понял вас! Как раз в вечерних чатах чаще всего теряются записи. Вы работаете сейчас в amoCRM, Bitrix24 или ведёте заявки прямо в WhatsApp?",
      },
      {
        user: "Пока только в WhatsApp, хотим подключить и посмотреть демо на этой неделе.",
        assistant:
          "Отлично! Зафиксировал ваш запрос: связка AI-продавец + CRM maydi идеально подойдёт, запуск от 1 дня. Передал заявку специалисту — согласуем удобное время демо.",
        qualified: true,
        qualificationReason:
          "Стоматологическая/медицинская клиника (Алматы), ~40 заявок/день, теряются вечерние лиды в WhatsApp, готова к демо",
      },
    ],
  },
  {
    id: "beauty_astana",
    label: "Салон красоты · Астана",
    adId: "12021984003344",
    campaignId: "12021984000200",
    ctwaClid: "ctwa_sandbox_beauty_astana_002",
    adHeadline: "Не теряйте записи в WhatsApp ночью",
    phone: "+7 702 777 88 99",
    demoSteps: [
      {
        user: "Привет, интересует автоматизация записей в салон.",
        assistant:
          "Здравствуйте! Расскажите, откуда сейчас идёт основной поток записей — Instagram Direct, WhatsApp или реклама Meta?",
      },
      {
        user: "Льём рекламу в Meta на WhatsApp, но не понимаем, какие объявления реально дают записи.",
        assistant:
          "Тогда вам подойдёт связка AI-продавца с управлением рекламой и Meta CAPI — будет видно окупаемость каждого креатива в ₸. Какой примерный объём заявок в день?",
      },
      {
        user: "Около 25 в день, хотим проверить на одном филиале в Астане.",
        assistant:
          "Супер, это отличный формат для пилота! Зафиксировал заявку — покажем живой дашборд в тенге и сценарий автоответов.",
        qualified: true,
        qualificationReason:
          "Салон красоты (Астана), ~25 заявок/день с рекламы Meta на WhatsApp, нужен AI-продавец и ROI/CAPI на 1 филиал",
      },
    ],
  },
  {
    id: "school_online",
    label: "Онлайн-школа · KZ",
    adId: "12021984005566",
    campaignId: "12021984000300",
    ctwaClid: "ctwa_sandbox_school_kz_003",
    adHeadline: "Сквозная окупаемость рекламы в ₸ + аудит менеджеров",
    phone: "+7 705 333 44 55",
    demoSteps: [
      {
        user: "Добрый день, нужно контролировать отдел продаж и рекламу.",
        assistant:
          "Здравствуйте! Подскажите, сколько у вас менеджеров в отделе продаж и какую CRM используете сейчас?",
      },
      {
        user: "5 менеджеров в amoCRM, заявки из Meta. Хотим видеть, где сливают лиды.",
        assistant:
          "Отлично! ИИ-аудит maydi подключается к amoCRM без переезда и проверяет каждую переписку, а Meta CAPI возвращает оплаты в рекламный кабинет. Готовы посмотреть демо?",
      },
      {
        user: "Да, давайте созвонимся завтра и посмотрим на примере.",
        assistant:
          "Договорились! Передал запрос специалисту с вашей задачей — связка ИИ-аудит + Meta CAPI поверх amoCRM.",
        qualified: true,
        qualificationReason:
          "Онлайн-школа (KZ), 5 менеджеров, amoCRM + реклама Meta, нужен ИИ-аудит и Meta CAPI, готова к демо завтра",
      },
    ],
  },
];

export function normalizeSandboxPhone(rawPhone: string): string {
  const digits = (rawPhone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 11 && digits.startsWith("8")) {
    return `7${digits.slice(1)}`;
  }
  return digits;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** Изоморфный синхронный SHA-256 (FIPS 180-4) — работает и в браузере, и в Node.js без модуля crypto. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

/** Возвращает SHA-256 hex (64 символа) от нормализованного номера телефона. */
export function hashPhoneSha256(rawPhone: string): string {
  const normalized = normalizeSandboxPhone(rawPhone);
  if (!normalized) return "";
  return sha256Hex(normalized);
}

export type WhatsAppSandboxInput = {
  testUserId: string;
  phone?: string;
  adId?: string;
  campaignId?: string;
  ctwaClid?: string;
  adHeadline?: string;
  previousStage?: SandboxStage;
  alreadyQualified?: boolean;
  qualified: boolean;
  qualificationReason?: string;
};

export type WhatsAppSandboxTrace = {
  dryRun: true;
  inbound: {
    channel: "whatsapp";
    phone: string;
    adId: string;
    campaignId: string;
    ctwaClid: string;
    adHeadline: string;
    eventId: string;
  };
  deal: {
    dealId: string;
    previousStage: SandboxStage;
    stage: SandboxStage;
    transitioned: boolean;
    changedBy: "ai_sales_agent" | null;
    note: string | null;
  };
  capi: {
    ready: boolean;
    deduplicated: boolean;
    eventId: string;
    payload: Record<string, unknown> | null;
  };
};

/** Строит детерминированную трассировку WhatsApp -> CRM -> Meta CAPI (строго dry-run). */
export function buildWhatsAppSandboxTrace(
  input: WhatsAppSandboxInput
): WhatsAppSandboxTrace {
  const cleanId = input.testUserId.replace(/[^\w-]/g, "").slice(0, 32) || "demo";
  const dealId = `sandbox_${cleanId}`;
  const capiEventId = `deal:${dealId}:stage:qualified`;
  const phone = normalizeSandboxPhone(input.phone || "");
  const adId = (input.adId || "").trim().slice(0, 64);
  const campaignId = (input.campaignId || "").trim().slice(0, 64);
  const ctwaClid = (input.ctwaClid || "").trim().slice(0, 200);
  const adHeadline = (input.adHeadline || "").trim().slice(0, 180);
  const previousStage: SandboxStage = input.previousStage || "new";
  const inboundEventId = `wa:sandbox:${cleanId}:${adId || "organic"}`;
  const reason = input.qualificationReason?.trim().slice(0, 500) || null;

  const isAlreadyQualified = Boolean(input.alreadyQualified) || previousStage === "qualified";

  let stage: SandboxStage;
  let transitioned = false;
  let changedBy: "ai_sales_agent" | null = null;
  let note: string | null = null;
  let capiReady = false;
  let capiDeduplicated = false;
  let capiPayload: Record<string, unknown> | null = null;

  const buildPayload = (): Record<string, unknown> => {
    const phHash = hashPhoneSha256(phone);
    const userData: Record<string, unknown> = {};
    if (phHash) userData.ph = [phHash];
    if (ctwaClid) userData.ctwa_clid = ctwaClid;

    return {
      data: [
        {
          event_name: "Lead",
          event_time: Math.floor(Date.now() / 1000),
          event_id: capiEventId,
          action_source: "system_generated",
          user_data: userData,
          custom_data: {
            event_source: "crm",
            lead_event_source: "maydi CRM",
            currency: "KZT",
            value: 0,
            ...(adId ? { ad_id: adId } : {}),
            ...(campaignId ? { campaign_id: campaignId } : {}),
          },
        },
      ],
    };
  };

  if (isAlreadyQualified) {
    stage = "qualified";
    transitioned = false;
    capiReady = true;
    capiDeduplicated = true;
    note = reason || "Сделка уже квалифицирована — повторное событие CAPI заблокировано";
    capiPayload = buildPayload();
  } else if (input.qualified) {
    stage = "qualified";
    transitioned = true;
    changedBy = "ai_sales_agent";
    note = reason || "Автоквалификация AI-продавцом";
    capiReady = true;
    capiDeduplicated = false;
    capiPayload = buildPayload();
  } else {
    stage = "in_progress";
    transitioned = previousStage === "new";
    capiReady = false;
    capiDeduplicated = false;
    capiPayload = null;
  }

  return {
    dryRun: true,
    inbound: {
      channel: "whatsapp",
      phone,
      adId,
      campaignId,
      ctwaClid,
      adHeadline,
      eventId: inboundEventId,
    },
    deal: {
      dealId,
      previousStage,
      stage,
      transitioned,
      changedBy,
      note,
    },
    capi: {
      ready: capiReady,
      deduplicated: capiDeduplicated,
      eventId: capiEventId,
      payload: capiPayload,
    },
  };
}
