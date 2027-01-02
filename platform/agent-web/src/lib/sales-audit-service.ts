import type { CrmActor } from "@/lib/crm-auth";
import { prisma } from "@/lib/prisma";

const MAX_AUDIT_CONVERSATIONS = 50;
const DEFAULT_UNANSWERED_THRESHOLD_SEC = 900; // 15 минут

export type AuditMessageInput = {
  role: string;
  content: string;
  createdAt: Date;
};

export type DeterministicDialogMetrics = {
  firstResponseSec: number | null;
  delayedResponse: boolean;
  unansweredTail: boolean;
  clientMessagesCount: number;
  staffMessagesCount: number;
};

export type LlmDialogAuditResult = {
  score: number;
  isLostOpportunity: boolean;
  missedObjections: string[];
  stageMismatch: string | null;
  summary: string;
  recommendations: string[];
};

export type DialogEvaluatorFn = (params: {
  maskedTranscript: string;
  metrics: DeterministicDialogMetrics;
  dealStage?: string | null;
}) => Promise<LlmDialogAuditResult>;

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[\s\t\r]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Маскирует телефоны и email в тексте переписки перед отправкой во внешнюю LLM.
 */
export function maskPiiForLlm(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]")
    .replace(/(?:\+?\d[\d\s\-()]{6,16}\d)/g, "[PHONE]");
}

/**
 * Детерминированный расчёт метрик времени ответа и «тишины» без LLM.
 */
export function computeConversationMetrics(
  messages: AuditMessageInput[],
  nowMs = Date.now(),
  unansweredThresholdSec = DEFAULT_UNANSWERED_THRESHOLD_SEC
): DeterministicDialogMetrics {
  const sorted = [...messages].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );

  let firstClientAt: number | null = null;
  let firstStaffAfterClientAt: number | null = null;
  let clientMessagesCount = 0;
  let staffMessagesCount = 0;

  for (const m of sorted) {
    const isClient = m.role === "user";
    const isStaff = m.role === "assistant" || m.role === "operator";
    const ts = m.createdAt.getTime();
    if (isClient) {
      clientMessagesCount += 1;
      if (firstClientAt === null) firstClientAt = ts;
    } else if (isStaff) {
      staffMessagesCount += 1;
      if (firstClientAt !== null && firstStaffAfterClientAt === null && ts >= firstClientAt) {
        firstStaffAfterClientAt = ts;
      }
    }
  }

  const firstResponseSec =
    firstClientAt !== null && firstStaffAfterClientAt !== null
      ? Math.max(0, Math.round((firstStaffAfterClientAt - firstClientAt) / 1000))
      : null;

  const delayedResponse =
    firstResponseSec !== null && firstResponseSec > unansweredThresholdSec;

  const last = sorted[sorted.length - 1];
  const unansweredTail = Boolean(
    last &&
      last.role === "user" &&
      (nowMs - last.createdAt.getTime()) / 1000 > unansweredThresholdSec
  );

  return {
    firstResponseSec,
    delayedResponse,
    unansweredTail,
    clientMessagesCount,
    staffMessagesCount,
  };
}

/** Детерминированный fallback-разбор диалога при отсутствии/сбое LLM. */
export function fallbackEvaluateDialog(
  metrics: DeterministicDialogMetrics,
  maskedTranscript: string,
  dealStage?: string | null
): LlmDialogAuditResult {
  let score = 80;
  const recommendations: string[] = [];
  const missedObjections: string[] = [];

  if (metrics.firstResponseSec === null && metrics.clientMessagesCount > 0) {
    score -= 40;
    recommendations.push("Ответить клиенту: в диалоге нет ни одного ответа менеджера.");
  } else if (metrics.delayedResponse) {
    score -= 20;
    recommendations.push("Сократить время первого ответа до 5–10 минут.");
  }

  if (metrics.unansweredTail) {
    score -= 25;
    recommendations.push("Закрыть хвост диалога: последнее сообщение клиента осталось без ответа.");
  }

  const lower = maskedTranscript.toLowerCase();
  const askedPriceOrTerms = /(цена|стоимост|сколько|тариф|рассроч|скидк|оплат)/i.test(lower);
  if (askedPriceOrTerms && (metrics.unansweredTail || metrics.firstResponseSec === null)) {
    missedObjections.push("Цена / условия оплаты");
    recommendations.push("Отработать запрос цены: предложить 2 тарифа и следующий шаг.");
  }
  if (/(дорого|подумаю|позже|сравн)/i.test(lower) && metrics.unansweredTail) {
    missedObjections.push("Сомнения / дорого");
    recommendations.push("Уточнить критерий выбора и предложить мини-демо или кейс.");
  }

  const isLostOpportunity =
    (askedPriceOrTerms && (metrics.unansweredTail || metrics.firstResponseSec === null)) ||
    (dealStage === "lost" && metrics.staffMessagesCount <= 1);

  const stageMismatch =
    dealStage === "new" && metrics.staffMessagesCount >= 2
      ? "Есть активная переписка, но сделка осталась в стадии new"
      : null;

  const clampedScore = Math.max(0, Math.min(100, score));
  const summary =
    metrics.firstResponseSec === null
      ? "Диалог без ответа менеджера."
      : metrics.unansweredTail
        ? `Первый ответ за ${metrics.firstResponseSec}с, но последний вопрос клиента без ответа.`
        : `Первый ответ за ${metrics.firstResponseSec}с, диалог обработан.`;

  return {
    score: clampedScore,
    isLostOpportunity,
    missedObjections,
    stageMismatch,
    summary,
    recommendations: recommendations.length
      ? recommendations
      : ["Поддерживать текущий темп ответа и фиксировать договорённости."],
  };
}

/** Жёсткий парсинг JSON из ответа LLM с fallback при любом сбое формата. */
export function parseLlmAuditJson(
  rawText: string,
  fallback: LlmDialogAuditResult
): LlmDialogAuditResult {
  try {
    const cleaned = rawText
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    const obj = JSON.parse(cleaned) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return fallback;
    }

    const scoreRaw = Number(obj.score);
    const score = Number.isFinite(scoreRaw)
      ? Math.max(0, Math.min(100, Math.round(scoreRaw)))
      : fallback.score;

    const isLostOpportunity =
      typeof obj.isLostOpportunity === "boolean"
        ? obj.isLostOpportunity
        : fallback.isLostOpportunity;

    const toStrArr = (val: unknown, fb: string[]): string[] =>
      Array.isArray(val)
        ? val
            .filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
            .map((x) => x.trim().slice(0, 200))
            .slice(0, 8)
        : fb;

    const missedObjections = toStrArr(obj.missedObjections, fallback.missedObjections);
    const recommendations = toStrArr(obj.recommendations, fallback.recommendations);
    const stageMismatch =
      typeof obj.stageMismatch === "string" && obj.stageMismatch.trim()
        ? obj.stageMismatch.trim().slice(0, 200)
        : null;
    const summary =
      typeof obj.summary === "string" && obj.summary.trim()
        ? obj.summary.trim().slice(0, 500)
        : fallback.summary;

    return {
      score,
      isLostOpportunity,
      missedObjections,
      stageMismatch,
      summary,
      recommendations,
    };
  } catch {
    return fallback;
  }
}

/** Вызов OpenAI Chat Completions (или fallback при отсутствии ключа/ошибке сети). */
export async function defaultLlmEvaluateDialog(params: {
  maskedTranscript: string;
  metrics: DeterministicDialogMetrics;
  dealStage?: string | null;
}): Promise<LlmDialogAuditResult> {
  const fallback = fallbackEvaluateDialog(
    params.metrics,
    params.maskedTranscript,
    params.dealStage
  );
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return fallback;
  }

  const baseUrl = (process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1").replace(
    /\/$/,
    ""
  );
  const model = process.env.SALES_AUDIT_LLM_MODEL?.trim() || "gpt-4o-mini";

  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              "Ты аудитор отдела продаж. Оцени диалог строго в JSON с полями: " +
              'score (0-100), isLostOpportunity (boolean), missedObjections (string[]), ' +
              'stageMismatch (string|null), summary (string, до 300 символов на русском), recommendations (string[]).',
          },
          {
            role: "user",
            content: JSON.stringify({
              firstResponseSec: params.metrics.firstResponseSec,
              unansweredTail: params.metrics.unansweredTail,
              dealStage: params.dealStage || null,
              transcript: params.maskedTranscript.slice(0, 6000),
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return fallback;
    }
    const data = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content || "";
    return content ? parseLlmAuditJson(content, fallback) : fallback;
  } catch {
    return fallback;
  }
}

export async function runSalesAudit(params: {
  actor: CrmActor;
  periodFrom: Date;
  periodTo: Date;
  managerId?: string | null;
  evaluator?: DialogEvaluatorFn;
}) {
  const { actor, periodFrom, periodTo } = params;
  const managerId = params.managerId?.trim() || null;
  const evaluator = params.evaluator ?? defaultLlmEvaluateDialog;

  const run = await prisma.salesAuditRun.create({
    data: {
      workspaceId: actor.workspaceId,
      requestedById: actor.userId,
      periodFrom,
      periodTo,
      managerId,
      status: "running",
    },
  });

  try {
    const conversations = await prisma.agentConversation.findMany({
      where: {
        workspaceId: actor.workspaceId,
        lastMessageAt: { gte: periodFrom, lte: periodTo },
        ...(managerId
          ? { deals: { some: { workspaceId: actor.workspaceId, assignedToId: managerId } } }
          : {}),
      },
      include: {
        messages: {
          orderBy: { createdAt: "asc" },
          take: 60,
        },
        deals: {
          where: { workspaceId: actor.workspaceId },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { id: true, stage: true },
        },
      },
      orderBy: { lastMessageAt: "desc" },
      take: MAX_AUDIT_CONVERSATIONS,
    });

    const itemsData: Array<{
      auditRunId: string;
      workspaceId: string;
      conversationId: string;
      dealId: string | null;
      score: number;
      firstResponseSec: number | null;
      isLostOpportunity: boolean;
      missedObjections: string[];
      stageMismatch: string | null;
      summary: string;
      recommendations: string[];
    }> = [];

    const issueCounts = new Map<string, number>();
    let totalScore = 0;
    let lostCount = 0;
    const responseTimes: number[] = [];

    for (const conv of conversations) {
      const metrics = computeConversationMetrics(conv.messages);
      if (metrics.firstResponseSec !== null) {
        responseTimes.push(metrics.firstResponseSec);
      }

      const rawTranscript = conv.messages
        .map((m) => `${m.role}: ${m.content}`)
        .join("\n");
      const maskedTranscript = maskPiiForLlm(rawTranscript);
      const linkedDeal = conv.deals[0] ?? null;

      const evalRes = await evaluator({
        maskedTranscript,
        metrics,
        dealStage: linkedDeal?.stage ?? null,
      });

      totalScore += evalRes.score;
      if (evalRes.isLostOpportunity) lostCount += 1;

      for (const obj of evalRes.missedObjections) {
        issueCounts.set(obj, (issueCounts.get(obj) || 0) + 1);
      }
      if (metrics.firstResponseSec === null && metrics.clientMessagesCount > 0) {
        issueCounts.set("Диалоги без ответа", (issueCounts.get("Диалоги без ответа") || 0) + 1);
      } else if (metrics.delayedResponse) {
        issueCounts.set("Медленный первый ответ (>15 мин)", (issueCounts.get("Медленный первый ответ (>15 мин)") || 0) + 1);
      }

      itemsData.push({
        auditRunId: run.id,
        workspaceId: actor.workspaceId,
        conversationId: conv.id,
        dealId: linkedDeal?.id ?? null,
        score: evalRes.score,
        firstResponseSec: metrics.firstResponseSec,
        isLostOpportunity: evalRes.isLostOpportunity,
        missedObjections: evalRes.missedObjections,
        stageMismatch: evalRes.stageMismatch,
        summary: evalRes.summary,
        recommendations: evalRes.recommendations,
      });
    }

    if (itemsData.length > 0) {
      await prisma.salesAuditItem.createMany({ data: itemsData });
    }

    const overallScore =
      itemsData.length > 0 ? Math.round(totalScore / itemsData.length) : 0;
    const avgFirstResponseSec =
      responseTimes.length > 0
        ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
        : null;

    const topIssues = Array.from(issueCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([issue, count]) => ({ issue, count }));

    const summaryText =
      itemsData.length === 0
        ? "За выбранный период диалогов не найдено."
        : `Разобрано диалогов: ${itemsData.length}. Средний балл: ${overallScore}/100. Потерянных заявок: ${lostCount}.`;

    const completed = await prisma.salesAuditRun.update({
      where: { id: run.id },
      data: {
        status: "completed",
        totalConversations: itemsData.length,
        avgFirstResponseSec,
        lostOpportunitiesCount: lostCount,
        overallScore,
        summaryText,
        topIssuesJson: topIssues as never,
        completedAt: new Date(),
      },
      include: { items: { orderBy: { score: "asc" } } },
    });

    return completed;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    await prisma.salesAuditRun
      .update({
        where: { id: run.id },
        data: {
          status: "failed",
          errorMessage: msg.slice(0, 500),
          completedAt: new Date(),
        },
      })
      .catch(() => {});
    throw error;
  }
}

export async function listSalesAuditRunsForActor(
  actor: CrmActor,
  opts?: { managerId?: string | null }
) {
  if (actor.role === "manager") {
    const requestedMgr = opts?.managerId?.trim();
    if (!requestedMgr || requestedMgr !== actor.userId) {
      return {
        ok: false as const,
        status: 403,
        error: "Менеджер может просматривать только свой личный аудит",
      };
    }
    const runs = await prisma.salesAuditRun.findMany({
      where: { workspaceId: actor.workspaceId, managerId: actor.userId },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    return { ok: true as const, runs };
  }

  const runs = await prisma.salesAuditRun.findMany({
    where: {
      workspaceId: actor.workspaceId,
      ...(opts?.managerId?.trim() ? { managerId: opts.managerId.trim() } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 30,
  });
  return { ok: true as const, runs };
}

export async function getSalesAuditRunDetailForActor(
  actor: CrmActor,
  runId: string
) {
  const run = await prisma.salesAuditRun.findUnique({
    where: { id: runId },
    include: {
      items: { orderBy: { score: "asc" } },
    },
  });

  if (!run || run.workspaceId !== actor.workspaceId) {
    return { ok: false as const, status: 404, error: "Запуск аудита не найден" };
  }
  if (actor.role === "manager" && run.managerId !== actor.userId) {
    return { ok: false as const, status: 403, error: "Нет доступа к аудиту отдела" };
  }
  return { ok: true as const, run };
}

export async function exportSalesAuditCsvForActor(
  actor: CrmActor,
  runId: string
): Promise<
  | { ok: true; csv: string }
  | { ok: false; status: number; error: string }
> {
  const detail = await getSalesAuditRunDetailForActor(actor, runId);
  if (!detail.ok) return detail;

  const header = [
    "audit_run_id",
    "conversation_id",
    "deal_id",
    "score",
    "first_response_sec",
    "is_lost_opportunity",
    "missed_objections",
    "stage_mismatch",
    "summary",
    "recommendations",
  ].join(",");

  const rows = detail.run.items.map((item) =>
    [
      detail.run.id,
      item.conversationId,
      item.dealId || "",
      item.score,
      item.firstResponseSec ?? "",
      item.isLostOpportunity ? "true" : "false",
      item.missedObjections.join("; "),
      item.stageMismatch || "",
      item.summary,
      item.recommendations.join("; "),
    ]
      .map(sanitizeCsvCell)
      .join(",")
  );

  return { ok: true, csv: `\uFEFF${[header, ...rows].join("\r\n")}` };
}
