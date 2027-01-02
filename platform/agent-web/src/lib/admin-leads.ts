import type { LeadStatusValue } from "@/lib/lead-status";

export type QuizAnswerItem = {
  questionId: string;
  question: string;
  optionId: string;
  option: string;
};

export type AdminLeadItem = {
  id: string;
  shortId: string;
  name: string;
  phone: string | null;
  email: string | null;
  source: string | null;
  status: LeadStatusValue;
  quizFit: string | null;
  quizAnswers: QuizAnswerItem[] | null;
  telegramUserId: string | null;
  channel: string | null;
  platformUserId: string | null;
  username: string | null;
  /** CRM «Обращения» — client questions + AI notes. */
  notes: string | null;
  /** Linked inbox conversation when known (for avatar). */
  conversationId: string | null;
  createdAt: string;
};

export const CHANNEL_LABELS: Record<string, string> = {
  telegram: "Telegram",
  instagram: "Instagram",
  whatsapp: "WhatsApp",
  threads: "Threads",
  wazzup: "Wazzup",
  test: "Тестовый чат",
};

export const FIT_LABELS: Record<string, string> = {
  strong: "Отлично подходит",
  good: "Хорошо подходит",
  explore: "Присматривается",
};

export function formatLeadDate(iso: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function asQuizAnswers(value: unknown): QuizAnswerItem[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (item): item is QuizAnswerItem =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as QuizAnswerItem).question === "string" &&
      typeof (item as QuizAnswerItem).option === "string"
  );
}

export function parseAdminLeadRow(row: Record<string, unknown>): AdminLeadItem {
  return {
    id: String(row.id),
    shortId: String(row.shortId),
    name: String(row.name),
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    source: (row.source as string | null) ?? null,
    status: row.status as LeadStatusValue,
    quizFit: (row.quizFit as string | null) ?? null,
    quizAnswers: asQuizAnswers(row.quizAnswers),
    telegramUserId: (row.telegramUserId as string | null) ?? null,
    channel: (row.channel as string | null) ?? null,
    platformUserId: (row.platformUserId as string | null) ?? null,
    username: (row.username as string | null) ?? null,
    notes: typeof row.notes === "string" ? row.notes : null,
    conversationId:
      typeof row.conversationId === "string" && row.conversationId.trim()
        ? row.conversationId.trim()
        : null,
    createdAt: String(row.createdAt),
  };
}
