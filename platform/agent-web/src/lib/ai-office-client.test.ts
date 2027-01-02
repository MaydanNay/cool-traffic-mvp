import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAiOfficeBridgeConfig,
  isCityDirectTrigger,
  matchesAiOfficeTrigger,
  sendResidentToAiOffice,
  sendStoryGiftToAiOffice,
} from "./ai-office-client";

describe("ai-office-client", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("пропускает отправку, когда AI_OFFICE_URL не задан или мост выключен", async () => {
    vi.stubEnv("AI_OFFICE_URL", "");
    const fetchMock = vi.fn<typeof fetch>();

    const r1 = await sendResidentToAiOffice(
      { username: "almaz_dev", text: "ГОРОД", source: "instagram_comment" },
      { fetchFn: fetchMock }
    );
    expect(r1).toEqual({ ok: true, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8030");
    vi.stubEnv("AI_OFFICE_ENABLED", "false");
    const r2 = await sendResidentToAiOffice(
      { username: "almaz_dev", text: "ГОРОД", source: "instagram_comment" },
      { fetchFn: fetchMock }
    );
    expect(r2).toEqual({ ok: true, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();

    // URL с user:pass отклоняется
    vi.stubEnv("AI_OFFICE_ENABLED", "true");
    vi.stubEnv("AI_OFFICE_URL", "http://user:pass@127.0.0.1:8030");
    expect(getAiOfficeBridgeConfig().enabled).toBe(false);

    // query и hash отбрасываются при нормализации
    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8030/sub/?foo=bar#x");
    expect(getAiOfficeBridgeConfig().baseUrl).toBe("http://127.0.0.1:8030/sub");
  });

  it("фильтрует по ключевым словам и поддерживает режим *", async () => {
    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8030/");
    vi.stubEnv("AI_OFFICE_ENABLED", "true");
    vi.stubEnv("AI_OFFICE_BRIDGE_SECRET", "sec-123");
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}", { status: 201 }));

    const rSkip = await sendResidentToAiOffice(
      { username: "buyer", text: "Сколько стоит курс?", source: "instagram_comment" },
      { fetchFn: fetchMock }
    );
    expect(rSkip).toEqual({ ok: true, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();

    vi.stubEnv("AI_OFFICE_TRIGGER_KEYWORDS", "*");
    const cfgAll = getAiOfficeBridgeConfig();
    expect(matchesAiOfficeTrigger("Привет!", cfgAll)).toBe(true);
    const rAll = await sendResidentToAiOffice(
      { username: "buyer", text: "Привет!", source: "instagram_dm" },
      { fetchFn: fetchMock }
    );
    expect(rAll).toEqual({ ok: true, status: 201 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("отправляет POST с X-Bridge-Secret и очищенными полями", async () => {
    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8030");
    vi.stubEnv("AI_OFFICE_BRIDGE_SECRET", "bridge-secret-xyz");
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}", { status: 201 }));

    const res = await sendResidentToAiOffice(
      {
        igUserId: "u_77",
        username: "@almaz_dev",
        text: "ГОРОД подтверждаю!",
        source: "instagram_dm",
        avatarUrl: "https://scontent.cdninstagram.com/pic.png",
      },
      { fetchFn: fetchMock }
    );

    expect(res).toEqual({ ok: true, status: 201 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8030/api/integrations/instagram/resident");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string>;
    expect(headers["X-Bridge-Secret"]).toBe("bridge-secret-xyz");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init?.body))).toEqual({
      ig_user_id: "u_77",
      username: "almaz_dev",
      text: "ГОРОД подтверждаю!",
      source: "instagram_dm",
      avatar_url: "https://scontent.cdninstagram.com/pic.png",
    });
  });

  it("не бросает исключений при HTTP 401/500 и сетевых ошибках", async () => {
    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8030");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const fetch401 = vi.fn<typeof fetch>(async () => new Response("no", { status: 401 }));
    const r1 = await sendResidentToAiOffice(
      { username: "a", text: "ГОРОД", source: "instagram_comment" },
      { fetchFn: fetch401 }
    );
    expect(r1).toEqual({ ok: false, status: 401, error: "HTTP 401" });

    const fetchNetErr = vi.fn<typeof fetch>(async () => {
      throw new Error("ECONNREFUSED");
    });
    const r2 = await sendResidentToAiOffice(
      { username: "a", text: "ГОРОД", source: "instagram_comment" },
      { fetchFn: fetchNetErr }
    );
    expect(r2).toEqual({ ok: false, error: "ECONNREFUSED" });
    expect(errSpy).toHaveBeenCalledTimes(2);
  });

  it("распознаёт триггеры воронки maydi City и не перехватывает вопросы о продажах", () => {
    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8045");
    vi.stubEnv("AI_OFFICE_ENABLED", "true");
    vi.stubEnv("AI_OFFICE_DM_BOT", "true");
    const cfg = getAiOfficeBridgeConfig();

    expect(isCityDirectTrigger("", true, cfg)).toBe(true);
    expect(isCityDirectTrigger("ГОРОД", false, cfg)).toBe(true);
    expect(isCityDirectTrigger("Я подписался ✅", false, cfg)).toBe(true);
    expect(isCityDirectTrigger("Привет! Код друга MAYDI-42", false, cfg)).toBe(true);
    expect(isCityDirectTrigger("Сколько стоит курс и тарифы?", false, cfg)).toBe(false);
    expect(isCityDirectTrigger("Хочу купить обучение", false, cfg)).toBe(false);
    expect(isCityDirectTrigger("Просто длинный вопрос про бизнес ".repeat(6), false, cfg)).toBe(false);
  });

  it("отправляет story-gift и возвращает распарсенные данные", async () => {
    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8045");
    vi.stubEnv("AI_OFFICE_ENABLED", "true");
    vi.stubEnv("AI_OFFICE_BRIDGE_SECRET", "bridge-sec");

    const fetchResident = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          resident: { id: "res-1", passport_no: 7, display_name: "@alex", referral_code: "MAYDI-7" },
          created: true,
          referral_code: "MAYDI-7",
          passport_url: "https://city.maydi.net/?q=%237",
          referrer_rewarded: true,
          referrer_display_name: "@leader",
          referrer_referrals_count: 1,
        }),
        { status: 201 }
      )
    );
    const r = await sendResidentToAiOffice(
      {
        igUserId: "u-7",
        username: "alex",
        text: "ГОРОД MAYDI-1",
        source: "instagram_dm",
        isFollower: true,
        forceConfirm: true,
      },
      { fetchFn: fetchResident }
    );
    expect(r.ok).toBe(true);
    expect(r.data?.referral_code).toBe("MAYDI-7");
    expect(r.data?.referrer_rewarded).toBe(true);

    const fetchGift = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          resident: { id: "res-1", passport_no: 7, display_name: "@alex", gift_unlocked: true },
          created: false,
          first_gift: true,
          gift_text: "🎁 Твой подарок!",
          gift_url: "https://maydi.net/gift",
          passport_url: "https://city.maydi.net/?q=%237",
        }),
        { status: 201 }
      )
    );
    const g = await sendStoryGiftToAiOffice(
      {
        igUserId: "u-7",
        username: "@alex",
        avatarUrl: "https://scontent.cdninstagram.com/a.jpg",
        isFollower: true,
      },
      { fetchFn: fetchGift }
    );
    expect(g.ok).toBe(true);
    expect(g.data?.gift_text).toBe("🎁 Твой подарок!");
    const [url, init] = fetchGift.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8045/api/integrations/instagram/story-gift");
    expect((init?.headers as Record<string, string>)["X-Bridge-Secret"]).toBe("bridge-sec");
  });

  it("не отфильтровывает кнопку подписки, код MAYDI-N и bypassTriggerCheck", async () => {
    vi.stubEnv("AI_OFFICE_URL", "http://127.0.0.1:8045");
    vi.stubEnv("AI_OFFICE_ENABLED", "true");
    vi.stubEnv("AI_OFFICE_TRIGGER_KEYWORDS", "город");
    const cfg = getAiOfficeBridgeConfig();

    expect(matchesAiOfficeTrigger("Я подписался ✅", cfg)).toBe(true);
    expect(matchesAiOfficeTrigger("MAYDI-42", cfg)).toBe(true);
    expect(matchesAiOfficeTrigger("Готово", cfg)).toBe(true);
    expect(matchesAiOfficeTrigger("Сколько стоит курс?", cfg)).toBe(false);

    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}", { status: 201 }));
    const r = await sendResidentToAiOffice(
      { username: "alex", text: "любой подтверждённый триггер", source: "instagram_dm" },
      { fetchFn: fetchMock, bypassTriggerCheck: true }
    );
    expect(r.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
