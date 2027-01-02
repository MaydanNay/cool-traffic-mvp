import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as GET_AUDIT_DETAIL } from "@/app/api/crm/audit/[id]/route";
import { GET as GET_AUDITS, POST as POST_AUDIT } from "@/app/api/crm/audit/route";
import { prisma } from "./prisma";
import {
  computeConversationMetrics,
  exportSalesAuditCsvForActor,
  fallbackEvaluateDialog,
  maskPiiForLlm,
  parseLlmAuditJson,
  runSalesAudit,
} from "./sales-audit-service";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("Модуль ИИ-аудита отдела продаж (sales_ai_audit)", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    for (const key of ["CRM_SERVICE_TOKEN"]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("изоляция тенантов и блокировка при выключенном тумблере sales_ai_audit", async () => {
    // Чужой workspaceId -> 403
    const rCross = await GET_AUDITS(
      new Request("http://localhost/api/crm/audit?workspaceId=tenant_b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rCross.status).toBe(403);

    // Модуль выключен -> 403
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: false,
      config: null,
    } as never);

    const rDisabled = await POST_AUDIT(
      new Request("http://localhost/api/crm/audit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({}),
      })
    );
    expect(rDisabled.status).toBe(403);

    // Модуль включён, но чужой auditRunId -> 404
    clearWorkspaceModuleCache();
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);
    vi.spyOn(prisma.salesAuditRun, "findUnique").mockResolvedValue({
      id: "run-b",
      workspaceId: "tenant_b",
      managerId: null,
      items: [],
    } as never);

    const rOtherRun = await GET_AUDIT_DETAIL(
      new Request("http://localhost/api/crm/audit/run-b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      }),
      { params: Promise.resolve({ id: "run-b" }) }
    );
    expect(rOtherRun.status).toBe(404);
  });

  it("RBAC: viewer не запускает аудит (403), manager не видит аудит отдела (403)", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);

    const rViewer = await POST_AUDIT(
      new Request("http://localhost/api/crm/audit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
        body: JSON.stringify({}),
      })
    );
    expect(rViewer.status).toBe(403);

    const rManagerDept = await GET_AUDITS(
      new Request("http://localhost/api/crm/audit?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-User-Id": "mgr-1",
          "X-Crm-Role": "manager",
        },
      })
    );
    expect(rManagerDept.status).toBe(403);
  });

  it("детерминированные метрики (firstResponseSec, без ответа) и маскирование PII", () => {
    const t0 = new Date("2026-12-21T06:00:00Z");
    const t1 = new Date("2026-12-21T06:02:00Z"); // +120 сек
    const t2 = new Date("2026-12-21T06:05:00Z");
    const now = new Date("2026-12-21T06:30:00Z").getTime();

    const m1 = computeConversationMetrics(
      [
        { role: "user", content: "Сколько стоит?", createdAt: t0 },
        { role: "operator", content: "Отвечаю", createdAt: t1 },
        { role: "user", content: "А рассрочка есть?", createdAt: t2 },
      ],
      now,
      900
    );
    expect(m1.firstResponseSec).toBe(120);
    expect(m1.delayedResponse).toBe(false);
    expect(m1.unansweredTail).toBe(true);

    const mNoReply = computeConversationMetrics(
      [{ role: "user", content: "Алло", createdAt: t0 }],
      now,
      900
    );
    expect(mNoReply.firstResponseSec).toBeNull();
    expect(mNoReply.unansweredTail).toBe(true);

    const masked = maskPiiForLlm(
      "Мой тел +7 (999) 123-45-67, почта client@example.com"
    );
    expect(masked).toContain("[PHONE]");
    expect(masked).toContain("[EMAIL]");
    expect(masked).not.toContain("999");
    expect(masked).not.toContain("client@example.com");
  });

  it("JSON-парсинг и fallback при сбое LLM + агрегация runSalesAudit", async () => {
    const fb = fallbackEvaluateDialog(
      {
        firstResponseSec: null,
        delayedResponse: false,
        unansweredTail: true,
        clientMessagesCount: 1,
        staffMessagesCount: 0,
      },
      "Сколько стоит?"
    );
    expect(fb.isLostOpportunity).toBe(true);

    // Невалидный JSON -> fallback
    const badParsed = parseLlmAuditJson("not-json-at-all", fb);
    expect(badParsed.score).toBe(fb.score);

    // Валидный JSON с ```json обёрткой
    const goodParsed = parseLlmAuditJson(
      '```json\n{"score": 92, "isLostOpportunity": false, "missedObjections": ["Сроки"], "stageMismatch": null, "summary": "Хорошо", "recommendations": ["Уточнить дату"]}\n```',
      fb
    );
    expect(goodParsed.score).toBe(92);
    expect(goodParsed.missedObjections).toEqual(["Сроки"]);

    vi.spyOn(prisma.salesAuditRun, "create").mockResolvedValue({
      id: "run-1",
      workspaceId: "tenant_a",
    } as never);
    vi.spyOn(prisma.agentConversation, "findMany").mockResolvedValue([
      {
        id: "conv-1",
        messages: [
          {
            role: "user",
            content: "Цена? Мой +7 701 555 44 33",
            createdAt: new Date("2026-12-21T06:00:00Z"),
          },
          {
            role: "operator",
            content: "Добрый день!",
            createdAt: new Date("2026-12-21T06:01:00Z"),
          },
        ],
        deals: [{ id: "deal-1", stage: "new" }],
      },
    ] as never);
    const itemsCreateMany = vi
      .spyOn(prisma.salesAuditItem, "createMany")
      .mockResolvedValue({ count: 1 } as never);
    const runUpdate = vi
      .spyOn(prisma.salesAuditRun, "update")
      .mockResolvedValue({
        id: "run-1",
        status: "completed",
        overallScore: 65,
        lostOpportunitiesCount: 1,
        items: [],
      } as never);

    const evaluator = vi.fn().mockResolvedValue({
      score: 65,
      isLostOpportunity: true,
      missedObjections: ["Цена"],
      stageMismatch: null,
      summary: "Не названа цена",
      recommendations: ["Отправить прайс"],
    });

    await runSalesAudit({
      actor: {
        workspaceId: "tenant_a",
        userId: "admin-1",
        email: "admin@t.ru",
        role: "admin",
      },
      periodFrom: new Date("2026-12-20T00:00:00Z"),
      periodTo: new Date("2026-12-21T23:59:59Z"),
      evaluator,
    });

    // В evaluator передан текст с замаскированным телефоном
    expect(evaluator).toHaveBeenCalledWith(
      expect.objectContaining({
        maskedTranscript: expect.stringContaining("[PHONE]"),
      })
    );
    expect(itemsCreateMany).toHaveBeenCalledTimes(1);
    expect(runUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "completed",
          overallScore: 65,
          lostOpportunitiesCount: 1,
          avgFirstResponseSec: 60,
        }),
      })
    );
  });

  it("CSV-экспорт отчёта защищён от формульных инъекций", async () => {
    vi.spyOn(prisma.salesAuditRun, "findUnique").mockResolvedValue({
      id: "run-csv",
      workspaceId: "tenant_a",
      managerId: null,
      items: [
        {
          id: "i1",
          conversationId: "conv-1",
          dealId: null,
          score: 40,
          firstResponseSec: 1200,
          isLostOpportunity: true,
          missedObjections: ["Цена"],
          stageMismatch: null,
          summary: "=HYPERLINK(\"http://evil\")",
          recommendations: ["+cmd"],
        },
      ],
    } as never);

    const csvRes = await exportSalesAuditCsvForActor(
      {
        workspaceId: "tenant_a",
        userId: "admin-1",
        email: "admin@t.ru",
        role: "admin",
      },
      "run-csv"
    );
    expect(csvRes.ok).toBe(true);
    if (csvRes.ok) {
      expect(csvRes.csv).toContain("\"'=HYPERLINK");
      expect(csvRes.csv).toContain("\"'+cmd\"");
    }
  });
});
