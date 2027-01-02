export const LEAD_STATUSES = ["NEW", "CONTACTED", "QUALIFIED", "CONVERTED", "REJECTED"] as const;

export type LeadStatusValue = (typeof LEAD_STATUSES)[number];

export const LEAD_STATUS_LABELS: Record<LeadStatusValue, string> = {
  NEW: "Новая",
  CONTACTED: "На связи",
  QUALIFIED: "Квалифицирована",
  CONVERTED: "Клиент",
  REJECTED: "Отклонена",
};

export function parseLeadStatus(value: unknown): LeadStatusValue | null {
  if (typeof value !== "string") return null;
  return LEAD_STATUSES.includes(value as LeadStatusValue) ? (value as LeadStatusValue) : null;
}
