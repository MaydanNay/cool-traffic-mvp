import { describe, expect, it } from "vitest";
import {
  BUILT_IN_QUIZZES,
  buildFbcFromFbclid,
  buildMetaAdQuizUrl,
  evaluateQuizSubmission,
  sanitizePhoneDigits,
  sanitizeQuizDefinition,
  quizContactProblem,
  quizProblem,
} from "./quiz-funnel";

const FORBIDDEN_WORDS = [
  "github",
  "open-source",
  "опенсорс",
  "docker",
  "n8n",
  "mixai",
  "mimora",
  "beri",
];

describe("quiz-funnel", () => {
  it("все 4 встроенных квиза валидны и не содержат запрещённых слов", () => {
    expect(BUILT_IN_QUIZZES).toHaveLength(4);
    for (const tpl of BUILT_IN_QUIZZES) {
      const checked = sanitizeQuizDefinition(tpl);
      expect(checked.ok).toBe(true);
      const serialized = JSON.stringify(tpl).toLowerCase();
      for (const word of FORBIDDEN_WORDS) {
        expect(serialized).not.toContain(word);
      }
    }
  });

  it("правильно квалифицирует горячего лида и включает отправку qualified_lead в CAPI", () => {
    const quiz = BUILT_IN_QUIZZES[0]; // maydi-sales-system, порог 60%
    const res = evaluateQuizSubmission(quiz, [
      { questionId: "q-niche", optionId: "clinic" }, // 25
      { questionId: "q-budget", optionId: "high" }, // 35
      { questionId: "q-speed", optionId: "slow" }, // 25
      { questionId: "q-goal", optionId: "system" }, // 25
    ]);

    expect(res.scorePct).toBe(100);
    expect(res.qualified).toBe(true);
    expect(res.tier).toBe("hot");
    expect(res.shouldSendCapi).toBe(true);
    expect(res.capiEventType).toBe("qualified_lead");
    expect(res.summaryLines).toHaveLength(4);
  });

  it("не отправляет холодного лида в CAPI в режиме qualified_only и отправляет в all_leads", () => {
    const qualifiedOnly = BUILT_IN_QUIZZES[0];
    const coldAnswers = [
      { questionId: "q-niche", optionId: "start" }, // 5
      { questionId: "q-budget", optionId: "none" }, // 0
      { questionId: "q-speed", optionId: "fast" }, // 15
      { questionId: "q-goal", optionId: "look" }, // 0
    ];

    const res1 = evaluateQuizSubmission(qualifiedOnly, coldAnswers);
    expect(res1.qualified).toBe(false);
    expect(res1.tier).toBe("cold");
    expect(res1.shouldSendCapi).toBe(false);

    const allLeadsQuiz = { ...qualifiedOnly, capiMode: "all_leads" as const };
    const res2 = evaluateQuizSubmission(allLeadsQuiz, coldAnswers);
    expect(res2.qualified).toBe(false);
    expect(res2.shouldSendCapi).toBe(true);
    expect(res2.capiEventType).toBe("lead_captured");
  });

  it("игнорирует дубли вопросов и поддельные optionId (защита от накрутки баллов)", () => {
    const quiz = BUILT_IN_QUIZZES[0];
    const res = evaluateQuizSubmission(quiz, [
      { questionId: "q-budget", optionId: "high" }, // 35
      { questionId: "q-budget", optionId: "high" }, // дубль — игнор
      { questionId: "q-niche", optionId: "fake-option" }, // не существует — игнор
      { questionId: "non-existent-q", optionId: "high" }, // не существует — игнор
    ]);

    expect(res.score).toBe(35);
    expect(res.matchedAnswers).toHaveLength(1);
    expect(res.qualified).toBe(false);
  });

  it("строго валидирует slug, минимум вопросов и очищает whatsappPhone", () => {
    expect(sanitizePhoneDigits("javascript:alert(1)")).toBe("");
    expect(sanitizePhoneDigits("8 (777) 123-45-67")).toBe("77771234567");
    expect(sanitizePhoneDigits("+7 701 555 00 11")).toBe("77015550011");

    const badSlug = sanitizeQuizDefinition({ ...BUILT_IN_QUIZZES[0], slug: "../etc/passwd" });
    expect(badSlug.ok).toBe(false);

    const spaceSlug = sanitizeQuizDefinition({ ...BUILT_IN_QUIZZES[0], slug: "my quiz" });
    expect(spaceSlug.ok).toBe(false);

    const upperSlug = sanitizeQuizDefinition({ ...BUILT_IN_QUIZZES[0], slug: "MyQuiz" });
    expect(upperSlug.ok).toBe(true);
    if (upperSlug.ok) {
      expect(upperSlug.quiz.slug).toBe("myquiz");
    }

    const oneQuestion = sanitizeQuizDefinition({
      ...BUILT_IN_QUIZZES[0],
      questions: [BUILT_IN_QUIZZES[0].questions[0]],
    });
    expect(oneQuestion.ok).toBe(false);

    const xssPhone = sanitizeQuizDefinition({
      ...BUILT_IN_QUIZZES[0],
      whatsappPhone: "javascript:alert(1)",
    });
    expect(xssPhone.ok).toBe(true);
    if (xssPhone.ok) {
      expect(xssPhone.quiz.whatsappPhone).toBeUndefined();
    }
  });

  it("генерирует рекламный URL с макросами Meta Ads и безопасный _fbc", () => {
    const url = buildMetaAdQuizUrl({
      origin: "https://agent.ai-pro-school.kz/",
      slug: "dental-implant-kz",
      workspaceId: "tenant_1",
      utmCampaign: "Almaty Implant May!",
    });
    expect(url).toContain("https://agent.ai-pro-school.kz/quiz/dental-implant-kz?");
    expect(url).toContain("utm_source=meta");
    expect(url).toContain("ad_id={{ad.id}}");
    expect(url).toContain("campaign_id={{campaign.id}}");
    expect(url).toContain("ws=tenant_1");

    expect(buildFbcFromFbclid("IwAR12345_abc-XYZ", 1_700_000_000_000)).toBe(
      "fb.1.1700000000000.IwAR12345_abc-XYZ"
    );
    expect(buildFbcFromFbclid("<script>bad</script>")).toBeUndefined();
    expect(buildFbcFromFbclid("short")).toBeUndefined();
  });
});

describe("quizProblem", () => {
  const quiz = BUILT_IN_QUIZZES[0];

  it("пропускает готовые шаблоны", () => {
    for (const q of BUILT_IN_QUIZZES) expect(quizProblem(q)).toBeNull();
  });

  it("не даёт серверу молча исправить пустые числа и телефон", () => {
    expect(quizProblem({ ...quiz, qualificationThreshold: NaN })).toMatch(/порог/);
    expect(quizProblem({ ...quiz, qualificationThreshold: 55.5 })).toMatch(/порог/);
    expect(quizProblem({ ...quiz, estimatedDealValueKzt: NaN })).toMatch(/чек/);
    expect(quizProblem({ ...quiz, whatsappPhone: "123" })).toMatch(/WhatsApp/);
    const questions = structuredClone(quiz.questions);
    questions[1].options[0].score = NaN;
    expect(quizProblem({ ...quiz, questions })).toMatch(/Вопрос 2/);
  });
});

describe("quizContactProblem", () => {
  it("принимает телефон, Telegram и почту", () => {
    for (const ok of ["+7 777 123 45 67", "87771234567", "@aliya_kz", "https://t.me/aliya_kz", "a@b.kz"]) {
      expect(quizContactProblem(ok)).toBeNull();
    }
  });

  it("не принимает то, по чему не связаться", () => {
    for (const bad of ["", "Алматы", "12345", "@", "@иван"]) expect(quizContactProblem(bad)).not.toBeNull();
  });
});
