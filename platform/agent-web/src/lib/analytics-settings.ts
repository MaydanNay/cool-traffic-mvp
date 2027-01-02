import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { DEFAULT_LLM_MODEL, normalizeLlmModel } from "@/lib/llm-models";

export const DEFAULT_WORK_HOURS = {
  "1": { start: "09:00", end: "19:00" },
  "2": { start: "09:00", end: "19:00" },
  "3": { start: "09:00", end: "19:00" },
  "4": { start: "09:00", end: "19:00" },
  "5": { start: "09:00", end: "19:00" },
  "6": { start: "09:00", end: "19:00" },
  "7": null,
};

export function analyticsEnabled(): boolean {
  const raw = (process.env.ANALYTICS_ENABLED || process.env.AMO_ENABLED || "").trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export async function getOrCreateAnalyticsSettings() {
  return prisma.analyticsSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      timezone: process.env.ANALYTICS_TIMEZONE || process.env.AMO_TIMEZONE || "Asia/Almaty",
      workHours: DEFAULT_WORK_HOURS as Prisma.InputJsonValue,
      holidays: [],
      evalModel: process.env.ANALYTICS_EVAL_MODEL || DEFAULT_LLM_MODEL,
      dailyLlmBudgetUsd: Number(process.env.ANALYTICS_DAILY_LLM_BUDGET_USD || "3") || 3,
    },
    update: {},
  });
}

export async function loadAnalyticsConsoleState() {
  const settings = await getOrCreateAnalyticsSettings();
  const [recipients, managers] = await Promise.all([
    prisma.reportRecipient.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.amoUser.findMany({
      orderBy: { name: "asc" },
      select: { amoUserId: true, name: true, isExcluded: true },
    }),
  ]);
  return { settings, recipients, managers };
}

export function parseAnalyticsSettingsInput(body: unknown):
  | {
      ok: true;
      data: {
        timezone: string;
        workHours: Prisma.InputJsonValue;
        holidays: string[];
        alertNewMin: number;
        alertOtherMin: number;
        alertEscalationMin: number;
        normFirstMin: number;
        normOtherMin: number;
        reportTime: string;
        evalModel: string;
        dailyLlmBudgetUsd: number;
        showClientSnippet: boolean;
      };
    }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Некорректный JSON" };
  const row = body as Record<string, unknown>;
  const timezone = typeof row.timezone === "string" && row.timezone.trim() ? row.timezone.trim() : "Asia/Almaty";
  const reportTime = typeof row.reportTime === "string" && /^\d{2}:\d{2}$/.test(row.reportTime) ? row.reportTime : "09:00";
  const evalModel = normalizeLlmModel(row.evalModel);
  const num = (value: unknown, fallback: number) => {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
  };
  const holidays = Array.isArray(row.holidays)
    ? row.holidays.map((item) => String(item)).filter((item) => /^\d{4}-\d{2}-\d{2}$/.test(item))
    : [];
  const workHours =
    row.workHours && typeof row.workHours === "object" ? (row.workHours as Prisma.InputJsonValue) : DEFAULT_WORK_HOURS;
  const budget = typeof row.dailyLlmBudgetUsd === "number" ? row.dailyLlmBudgetUsd : Number(row.dailyLlmBudgetUsd);
  return {
    ok: true,
    data: {
      timezone,
      workHours,
      holidays,
      alertNewMin: num(row.alertNewMin, 10),
      alertOtherMin: num(row.alertOtherMin, 30),
      alertEscalationMin: num(row.alertEscalationMin, 120),
      normFirstMin: num(row.normFirstMin, 10),
      normOtherMin: num(row.normOtherMin, 30),
      reportTime,
      evalModel,
      dailyLlmBudgetUsd: Number.isFinite(budget) && budget >= 0 ? budget : 3,
      showClientSnippet: row.showClientSnippet !== false,
    },
  };
}
