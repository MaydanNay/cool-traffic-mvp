import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as DELETE_REP, PATCH as PATCH_REP } from "@/app/api/crm/reputation/[id]/route";
import { GET as GET_REP_EXPORT } from "@/app/api/crm/reputation/export/route";
import { GET as GET_REP, POST as POST_REP } from "@/app/api/crm/reputation/route";
import { GET as GET_REP_SETTINGS, PUT as PUT_REP_SETTINGS } from "@/app/api/crm/reputation/settings/route";
import { GET as GET_PUBLIC_REVIEW, POST as POST_PUBLIC_REVIEW } from "@/app/api/public/review/[token]/route";
import { POST as POST_REP_WEBHOOK } from "@/app/api/webhooks/reputation/[workspaceId]/route";
import {
  AGENT_ADMIN_COOKIE,
  createPasswordSessionToken,
} from "@/lib/password-auth";
import { prisma } from "./prisma";
import {
  buildPublicReviewUrl,
  clearReputationRateLimits,
  fallbackAnalyzeNegativeFeedback,
  getPublicReviewByToken,
  hashReputationWebhookSecret,
  inviteGreetingName,
  submitPublicReview,
  triggerReputationOnCrmDealWon,
  toPublicReputationConfig,
  validateSafeExternalReviewUrl,
  verifyReputationWebhookSecret,
} from "./reputation-service";
import { clearWorkspaceModuleCache } from "./workspace-modules";

describe("Модуль AI-репутация и перехват негатива (ai_reputation)", () => {
  const prevEnv: Record<string, string | undefined> = {};
  const plainSecret = "rep-webhook-secret-test-123456";
  const secretHash = hashReputationWebhookSecret(plainSecret);
  const sampleToken = "tok_reputation_test_1234";

  beforeEach(() => {
    clearWorkspaceModuleCache();
    clearReputationRateLimits();
    for (const key of [
      "CRM_SERVICE_TOKEN",
      "AGENT_ADMIN_EMAIL",
      "AGENT_ADMIN_PASSWORD",
      "AGENT_SESSION_SECRET",
      "ADMIN_BOT_TOKEN",
      "AGENT_PUBLIC_URL",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
    process.env.AGENT_ADMIN_EMAIL = "owner@maydi.kz";
    process.env.AGENT_ADMIN_PASSWORD = "strong-test-password-123";
    process.env.AGENT_SESSION_SECRET = "test-session-secret-key-at-least-32-chars";
    process.env.ADMIN_BOT_TOKEN = "123456:TEST_BOT_TOKEN";
    process.env.AGENT_PUBLIC_URL = "https://agent.ai-pro-school.kz";
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENROUTER_API_KEY;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  it("валидирует ссылки 2ГИС/Google (отклоняет javascript:, http://, приватные IP) и скрывает секрет", () => {
    expect(validateSafeExternalReviewUrl("https://2gis.kz/almaty/firm/123")).toBe(
      "https://2gis.kz/almaty/firm/123"
    );
    expect(validateSafeExternalReviewUrl("https://g.page/r/abc/review")).toBe(
      "https://g.page/r/abc/review"
    );
    expect(validateSafeExternalReviewUrl("javascript:alert(1)")).toBeNull();
    expect(validateSafeExternalReviewUrl("http://2gis.kz/almaty/firm/123")).toBeNull();
    expect(validateSafeExternalReviewUrl("https://127.0.0.1/review")).toBeNull();
    expect(validateSafeExternalReviewUrl("https://user:pass@2gis.kz/firm")).toBeNull();

    expect(verifyReputationWebhookSecret(secretHash, plainSecret)).toBe(true);
    expect(verifyReputationWebhookSecret(secretHash, "wrong")).toBe(false);

    const pub = toPublicReputationConfig({
      brandName: "Дента Плюс",
      welcomeQuestion: "Оцените визит",
      positiveMinRating: 4,
      twoGisUrl: "https://2gis.kz/almaty/firm/123",
      googleMapsUrl: null,
      yandexMapsUrl: null,
      autoSendOnCrmWon: true,
      whatsappChannel: "auto",
      whatsappTemplate: "Привет {reviewUrl}",
      telegramAlertsEnabled: true,
      telegramChatId: "-1001234567890",
      webhookEnabled: true,
      webhookSecretSha256: secretHash,
      webhookSecretLast4: "3456",
    });
    expect(pub.webhookSecretConfigured).toBe(true);
    expect("webhookSecretSha256" in pub).toBe(false);
  });

  it("публичная воронка: до оценки ссылок на 2ГИС/Google нет, после 2★ и 5★ они есть, клик логируется", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        reputation: {
          brandName: "Клиника Улыбка",
          positiveMinRating: 4,
          twoGisUrl: "https://2gis.kz/almaty/firm/777",
          googleMapsUrl: "https://g.page/r/smile/review",
          telegramAlertsEnabled: true,
          telegramChatId: "-1001234567890",
        },
      },
    } as never);

    // 1. GET pending -> platforms пустой массив!
    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValueOnce({
      id: "r1",
      workspaceId: "tenant_a",
      token: sampleToken,
      clientName: "Айнур",
      branchName: "Абая",
      status: "pending",
      rating: null,
    } as never);
    const rGet = await GET_PUBLIC_REVIEW(
      new Request(`https://agent.ai-pro-school.kz/api/public/review/${sampleToken}`),
      { params: Promise.resolve({ token: sampleToken }) }
    );
    expect(rGet.status).toBe(200);
    const getBody = (await rGet.json()) as { review: { platforms: unknown[] } };
    expect(getBody.review.platforms).toEqual([]);

    // 2. POST 2★ -> intercepted, ссылки отдаются и недовольному, уходит Telegram-алерт, PII замаскирован
    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValueOnce({
      id: "r1",
      workspaceId: "tenant_a",
      token: sampleToken,
      clientName: "Айнур",
      clientPhoneMasked: "***4567",
      branchName: "Абая",
      status: "pending",
    } as never);
    const updateSpy = vi.spyOn(prisma.reputationRequest, "update").mockResolvedValue({} as never);
    const saveSpy = vi
      .spyOn(prisma.reputationRequest, "updateMany")
      .mockResolvedValue({ count: 1 } as never);
    const tgFetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));

    const rNeg = await submitPublicReview({
      token: sampleToken,
      rating: 2,
      feedbackText: "Ждала приём 25 минут, мой номер +7 701 555 44 33",
      evaluator: async (p) => fallbackAnalyzeNegativeFeedback(p),
      telegramFetch: tgFetch,
    });
    expect(rNeg.ok).toBe(true);
    if (rNeg.ok) {
      expect(rNeg.status).toBe("intercepted");
      expect(rNeg.platforms.map((p) => p.key)).toEqual(["2gis", "google"]);
    }
    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "intercepted",
          rating: 2,
          issueCategory: "Ожидание",
          feedbackText: expect.stringContaining("[PHONE]"),
        }),
      })
    );
    expect(tgFetch).toHaveBeenCalledTimes(1);

    // 3. POST 5★ -> positive + ссылки на 2ГИС и Google
    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValueOnce({
      id: "r2",
      workspaceId: "tenant_a",
      token: sampleToken,
      status: "pending",
    } as never);
    const rPos = await POST_PUBLIC_REVIEW(
      new Request(`https://agent.ai-pro-school.kz/api/public/review/${sampleToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rating: 5 }),
      }),
      { params: Promise.resolve({ token: sampleToken }) }
    );
    expect(rPos.status).toBe(200);
    const posBody = (await rPos.json()) as { status: string; platforms: Array<{ key: string }> };
    expect(posBody.status).toBe("positive");
    expect(posBody.platforms.map((p) => p.key)).toEqual(["2gis", "google"]);

    // 4. Клик по 2ГИС логируется
    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValueOnce({
      id: "r2",
      workspaceId: "tenant_a",
      token: sampleToken,
      status: "positive",
    } as never);
    const rClick = await POST_PUBLIC_REVIEW(
      new Request(`https://agent.ai-pro-school.kz/api/public/review/${sampleToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redirectedTo: "2gis" }),
      }),
      { params: Promise.resolve({ token: sampleToken }) }
    );
    expect(rClick.status).toBe(200);
    expect(updateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { redirectedTo: "2gis" },
      })
    );
  });

  it("RBAC, CSRF и изоляция тенантов на админских маршрутах", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: { reputation: { brandName: "Test" } },
    } as never);

    // viewer/manager не видят настройки и не могут создавать/удалять
    const rMgrSet = await GET_REP_SETTINGS(
      new Request("http://localhost/api/crm/reputation/settings?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "manager",
        },
      })
    );
    expect(rMgrSet.status).toBe(403);

    const rMgrCreate = await POST_REP(
      new Request("http://localhost/api/crm/reputation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "manager",
        },
        body: JSON.stringify({ demoNegative: true }),
      })
    );
    expect(rMgrCreate.status).toBe(403);

    // viewer не может закрывать негатив
    const rViewerPatch = await PATCH_REP(
      new Request("http://localhost/api/crm/reputation/r1", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
        body: JSON.stringify({ resolutionNote: "ok" }),
      }),
      { params: Promise.resolve({ id: "r1" }) }
    );
    expect(rViewerPatch.status).toBe(403);

    // Чужой workspaceId при DELETE -> 404
    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValueOnce({
      id: "r-other",
      workspaceId: "tenant_b",
    } as never);
    const rDelOther = await DELETE_REP(
      new Request("http://localhost/api/crm/reputation/r-other", {
        method: "DELETE",
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      }),
      { params: Promise.resolve({ id: "r-other" }) }
    );
    expect(rDelOther.status).toBe(404);

    // CSRF на PUT settings -> 403
    const token = createPasswordSessionToken("owner@maydi.kz");
    const rCsrf = await PUT_REP_SETTINGS(
      new Request("https://agent.ai-pro-school.kz/api/crm/reputation/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Host: "agent.ai-pro-school.kz",
          Origin: "https://evil.example",
          Cookie: `${AGENT_ADMIN_COOKIE}=${token}`,
        },
        body: JSON.stringify({ brandName: "Hack" }),
      })
    );
    expect(rCsrf.status).toBe(403);

    // Чужой workspaceId в GET -> 403
    const rCross = await GET_REP(
      new Request("http://localhost/api/crm/reputation?workspaceId=tenant_b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rCross.status).toBe(403);
  });

  it("входящий вебхук: 401/403, идемпотентность, маскирование телефона и защищённый CSV", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        reputation: {
          brandName: "Салон Лайм",
          webhookEnabled: true,
          webhookSecretSha256: secretHash,
          webhookSecretLast4: "3456",
          whatsappChannel: "none",
        },
      },
    } as never);

    // Неверный секрет -> 401
    const r401 = await POST_REP_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/reputation/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Reputation-Webhook-Secret": "wrong",
        },
        body: JSON.stringify({ externalOrderId: "ord-1", phone: "+77015554433" }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(r401.status).toBe(401);

    // Успешное создание (полный телефон НЕ сохраняется!)
    const findFirstSpy = vi
      .spyOn(prisma.reputationRequest, "findFirst")
      .mockResolvedValueOnce(null);
    const createSpy = vi.spyOn(prisma.reputationRequest, "create").mockResolvedValue({
      id: "rep-1",
    } as never);

    const rOk = await POST_REP_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/reputation/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Reputation-Webhook-Secret": plainSecret,
        },
        body: JSON.stringify({
          externalOrderId: "ord-1",
          clientName: "Алия",
          phone: "+77015554433",
          branchName: "Астана",
        }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rOk.status).toBe(201);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clientPhoneMasked: "***4433",
          externalOrderId: "ord-1",
        }),
      })
    );

    // Повторный вебхук -> duplicate: true
    findFirstSpy.mockResolvedValueOnce({ id: "rep-1", token: sampleToken } as never);
    const rDup = await POST_REP_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/reputation/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Reputation-Webhook-Secret": plainSecret,
        },
        body: JSON.stringify({ externalOrderId: "ord-1", phone: "+77015554433" }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rDup.status).toBe(200);
    const dupBody = (await rDup.json()) as { duplicate?: boolean };
    expect(dupBody.duplicate).toBe(true);
    expect(createSpy).toHaveBeenCalledTimes(1);

    // CSV-экспорт защищён от формул и выставляет nosniff/no-store
    vi.spyOn(prisma.reputationRequest, "findMany").mockResolvedValueOnce([
      {
        id: "csv-1",
        createdAt: new Date("2026-12-28T10:00:00Z"),
        source: "manual",
        status: "intercepted",
        rating: 2,
        clientName: "=HYPERLINK(\"http://evil\")",
        clientPhoneMasked: "***4433",
        branchName: "+branch",
        issueCategory: "Ожидание",
        redirectedTo: null,
        feedbackText: "@cmd",
        aiDraftReply: "Извините",
        resolutionNote: null,
      },
    ] as never);
    const rCsv = await GET_REP_EXPORT(
      new Request("http://localhost/api/crm/reputation/export?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rCsv.status).toBe(200);
    expect(rCsv.headers.get("x-content-type-options")).toBe("nosniff");
    expect(rCsv.headers.get("cache-control")).toBe("no-store");
    const csvText = await rCsv.text();
    expect(csvText).toContain("\"'=HYPERLINK");
    expect(csvText).toContain("\"'+branch\"");
    expect(csvText).toContain("\"'@cmd\"");
  });

  it("повторная отправка отзыва для resolved/intercepted не перезаписывает запись и не вызывает LLM/Telegram", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        reputation: {
          brandName: "Клиника Улыбка",
          positiveMinRating: 4,
          twoGisUrl: "https://2gis.kz/almaty/firm/777",
        },
      },
    } as never);

    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValueOnce({
      id: "r-resolved",
      workspaceId: "tenant_a",
      token: sampleToken,
      status: "resolved",
      rating: 2,
    } as never);
    const updateSpy = vi.spyOn(prisma.reputationRequest, "update").mockResolvedValue({} as never);
    const evalSpy = vi.fn();
    const tgFetch = vi.fn();

    const rAgain = await submitPublicReview({
      token: sampleToken,
      rating: 5,
      feedbackText: "Попытка перезаписать",
      evaluator: evalSpy,
      telegramFetch: tgFetch,
    });
    expect(rAgain.ok).toBe(true);
    if (rAgain.ok) {
      expect("alreadySubmitted" in rAgain && rAgain.alreadySubmitted).toBe(true);
      expect(rAgain.status).toBe("resolved");
      expect(rAgain.rating).toBe(2);
      expect(rAgain.platforms.map((p) => p.key)).toEqual(["2gis"]);
    }
    expect(updateSpy).not.toHaveBeenCalled();
    expect(evalSpy).not.toHaveBeenCalled();
    expect(tgFetch).not.toHaveBeenCalled();

    // intercepted также не перезаписывается
    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValueOnce({
      id: "r-intercepted",
      workspaceId: "tenant_a",
      token: sampleToken,
      status: "intercepted",
      rating: 1,
    } as never);
    const rInterceptedAgain = await submitPublicReview({
      token: sampleToken,
      rating: 4,
      evaluator: evalSpy,
      telegramFetch: tgFetch,
    });
    expect(rInterceptedAgain.ok).toBe(true);
    if (rInterceptedAgain.ok) {
      expect("alreadySubmitted" in rInterceptedAgain && rInterceptedAgain.alreadySubmitted).toBe(true);
      expect(rInterceptedAgain.status).toBe("intercepted");
      expect(rInterceptedAgain.rating).toBe(1);
      expect(rInterceptedAgain.platforms.map((p) => p.key)).toEqual(["2gis"]);
    }
    expect(updateSpy).not.toHaveBeenCalled();
    expect(evalSpy).not.toHaveBeenCalled();
    expect(tgFetch).not.toHaveBeenCalled();
  });

  it("buildPublicReviewUrl принимает валидный origin и безопасно откатывается на дефолтный домен при мусоре/javascript:", () => {
    expect(buildPublicReviewUrl("tok_abc", "https://app.maydi.net")).toBe(
      "https://app.maydi.net/review/tok_abc"
    );
    expect(buildPublicReviewUrl("tok_abc", "https://app.maydi.net/some/path?x=1")).toBe(
      "https://app.maydi.net/review/tok_abc"
    );
    expect(buildPublicReviewUrl("tok_abc", "javascript:alert(1)")).toBe(
      "https://agent.ai-pro-school.kz/review/tok_abc"
    );
    expect(buildPublicReviewUrl("tok_abc", "https://user:pass@evil.example")).toBe(
      "https://agent.ai-pro-school.kz/review/tok_abc"
    );
    expect(buildPublicReviewUrl("tok_abc", "not-a-valid-url")).toBe(
      "https://agent.ai-pro-school.kz/review/tok_abc"
    );
  });

  it("в приглашении обращаемся по имени, а не по названию сделки, телефону или нику", () => {
    expect(inviteGreetingName("Айгуль Сапарова", "Сделка: Айгуль Сапарова")).toBe("Айгуль Сапарова");
    for (const name of ["Сделка: Айгуль", "77070001122", "@aigul", "Новый лид", "Клиент", " ", null]) {
      expect(inviteGreetingName(name)).toBeNull();
    }
    expect(inviteGreetingName("Имплантация", "Имплантация")).toBeNull();
  });

  it("одновременные события по одной сделке создают один запрос отзыва", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: { reputation: { autoSendOnCrmWon: true, whatsappChannel: "none" } },
    } as never);
    vi.spyOn(prisma.reputationRequest, "findFirst").mockResolvedValue(null);
    vi.spyOn(prisma.reputationRequest, "update").mockResolvedValue({} as never);
    const ids = new Set<string>();
    vi.spyOn(prisma.reputationRequest, "create").mockImplementation(((args: { data: { id: string } }) => {
      if (ids.has(args.data.id)) return Promise.reject(Object.assign(new Error("dup"), { code: "P2002" }));
      ids.add(args.data.id);
      return Promise.resolve({ id: args.data.id });
    }) as never);

    const won = () => triggerReputationOnCrmDealWon({ workspaceId: "tenant_a", dealId: "d1", phone: "77070001122" });
    const results = await Promise.all([won(), won()]);
    expect(results.filter((r) => r.triggered)).toHaveLength(1);
    expect(results.find((r) => !r.triggered)?.reason).toBe("duplicate");
  });

  it("второе нажатие, пока идёт разбор жалобы, не создаёт второй разбор и уведомление", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: { reputation: { positiveMinRating: 4 } },
    } as never);
    vi.spyOn(prisma.reputationRequest, "findUnique")
      .mockResolvedValueOnce({ id: "r1", workspaceId: "tenant_a", status: "pending", rating: null } as never)
      .mockResolvedValueOnce({ id: "r1", workspaceId: "tenant_a", status: "intercepted", rating: 2 } as never);
    vi.spyOn(prisma.reputationRequest, "updateMany").mockResolvedValue({ count: 0 } as never);
    const evaluator = vi.fn();
    const res = await submitPublicReview({ token: sampleToken, rating: 5, evaluator });
    expect(res).toMatchObject({ ok: true, alreadySubmitted: true, status: "intercepted", platforms: [] });
    expect(evaluator).not.toHaveBeenCalled();
  });

  it("сбой разбора жалобы не отменяет уведомление, страница не обращается по телефону", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: { reputation: { telegramAlertsEnabled: true, telegramChatId: "-1001234567890" } },
    } as never);
    vi.spyOn(prisma.reputationRequest, "findUnique").mockResolvedValue({
      id: "r1", workspaceId: "tenant_a", status: "pending", rating: null, clientName: "77070001122",
    } as never);
    vi.spyOn(prisma.reputationRequest, "updateMany").mockResolvedValue({ count: 1 } as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await getPublicReviewByToken(sampleToken);
    expect(page.ok && page.review.clientName).toBeNull();

    const telegramFetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const res = await submitPublicReview({
      token: sampleToken,
      rating: 1,
      feedbackText: "Долго ждали",
      evaluator: () => Promise.reject(new Error("LLM")),
      telegramFetch,
    });
    expect(res).toMatchObject({ ok: true, status: "intercepted" });
    expect(telegramFetch).toHaveBeenCalledTimes(1);
  });
});
