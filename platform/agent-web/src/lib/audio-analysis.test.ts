import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CrmActor } from "@/lib/crm-auth";
import {
  checkAudioAnalysisRateLimit,
  clearAudioAnalysisRateLimit,
  createAudioAnalysisForActor,
  deleteAudioAnalysisForActor,
  listAudioAnalyses,
  MAX_AUDIO_ANALYSIS_BYTES,
  runAdditionalAudioAnalysisForActor,
  validateUploadedAudio,
  type AudioAnalysisRecord,
  type AudioModeResult,
} from "@/lib/audio-analysis-service";
import { prisma } from "@/lib/prisma";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { AUDIO_ANALYSES_STORAGE_KEY } from "@/lib/workspace-modules";

function makeOggBuffer(): Buffer {
  return Buffer.concat([Buffer.from("OggS"), Buffer.alloc(64, 0)]);
}

function makeM4aBuffer(): Buffer {
  return Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypM4A "), Buffer.alloc(32, 0)]);
}

function mockWorkspaceStore() {
  const store = new Map<string, { records: AudioAnalysisRecord[] }>();
  vi.spyOn(prisma.workspaceModule, "findUnique").mockImplementation(((args: {
    where: { workspaceId_moduleKey: { workspaceId: string; moduleKey: string } };
  }) => {
    const key = `${args.where.workspaceId_moduleKey.workspaceId}:${args.where.workspaceId_moduleKey.moduleKey}`;
    const data = store.get(key);
    return Promise.resolve(data ? ({ config: data } as never) : (null as never));
  }) as never);

  vi.spyOn(prisma.workspaceModule, "upsert").mockImplementation(((args: {
    where: { workspaceId_moduleKey: { workspaceId: string; moduleKey: string } };
    create: { config: { records: AudioAnalysisRecord[] } };
    update: { config: { records: AudioAnalysisRecord[] } };
  }) => {
    const key = `${args.where.workspaceId_moduleKey.workspaceId}:${args.where.workspaceId_moduleKey.moduleKey}`;
    store.set(key, args.update.config);
    return Promise.resolve({ config: args.update.config } as never);
  }) as never);

  vi.spyOn(prisma, "$transaction").mockImplementation(((fn: (tx: typeof prisma) => Promise<unknown>) =>
    fn(prisma)) as never);
  vi.spyOn(prisma, "$queryRaw").mockResolvedValue([] as never);

  return store;
}

const adminA: CrmActor = { workspaceId: "ws_a", userId: "u_a", role: "admin", email: "a@test.kz" } as CrmActor;
const adminB: CrmActor = { workspaceId: "ws_b", userId: "u_b", role: "admin", email: "b@test.kz" } as CrmActor;
const viewerA: CrmActor = { workspaceId: "ws_a", userId: "v_a", role: "viewer", email: "v@test.kz" } as CrmActor;

const sampleResult = (mode: AudioModeResult["mode"], prompt: string | null = null): AudioModeResult => ({
  mode,
  prompt,
  summary: `Резюме (${mode})`,
  highlights: ["Договорились созвониться завтра"],
  tasks: [{ title: "Отправить прайс", owner: "Алия", due: "завтра" }],
  risks: [],
  nextSteps: ["Подготовить КП"],
  answer: mode === "custom" ? "Сумма: 250 000 ₸" : null,
  analyzedAt: "2026-12-31T01:00:00.000Z",
  source: "llm",
});

describe("AI-анализ аудио и встреч (audio-analysis-service)", () => {
  beforeEach(() => {
    clearAudioAnalysisRateLimit();
    mockWorkspaceStore();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("валидирует magic bytes, расширения, лимит 10 МБ и path traversal", () => {
    const okOgg = validateUploadedAudio(makeOggBuffer(), "../../voice/client.opus");
    expect(okOgg.ok).toBe(true);
    if (okOgg.ok) {
      expect(okOgg.canonicalExt).toBe("ogg");
      expect(okOgg.safeDisplayName).toBe("client.opus");
    }

    const okM4a = validateUploadedAudio(makeM4aBuffer(), "meeting.m4a");
    expect(okM4a.ok).toBe(true);

    // Поддельный mp3 с обычным текстом должен отклоняться
    const fakeMp3 = validateUploadedAudio(Buffer.from("not an audio file"), "evil.mp3");
    expect(fakeMp3.ok).toBe(false);

    // Несовпадение расширения и содержимого
    const mismatch = validateUploadedAudio(makeOggBuffer(), "fake.mp3");
    expect(mismatch.ok).toBe(false);

    // Недопустимое расширение
    const badExt = validateUploadedAudio(makeOggBuffer(), "script.exe");
    expect(badExt.ok).toBe(false);

    // Превышение лимита 10 МБ
    const huge = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(MAX_AUDIO_ANALYSIS_BYTES, 0)]);
    const tooBig = validateUploadedAudio(huge, "huge.ogg");
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.status).toBe(413);
  });

  it("создаёт разбор из аудио, маскирует PII перед LLM и позволяет доанализ без повторного STT", async () => {
    const transcribe = vi.fn().mockResolvedValue({
      ok: true,
      text: "Здравствуйте, мой номер +7 701 555 44 33, почта test@example.kz, бюджет 250 000 ₸. Нужно отправить прайс до завтра.",
    });
    let seenTranscript = "";
    const analyze = vi.fn(async ({ maskedTranscript, mode, customPrompt }) => {
      seenTranscript = maskedTranscript;
      return sampleResult(mode, customPrompt ?? null);
    });

    const created = await createAudioAnalysisForActor(
      adminA,
      {
        title: "Звонок по клинике",
        mode: "summary",
        audioBuffer: makeOggBuffer(),
        filename: "clinic.opus",
      },
      { transcribe, analyze }
    );

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(seenTranscript).toContain("[PHONE]");
    expect(seenTranscript).toContain("[EMAIL]");
    expect(seenTranscript).toContain("250 000 ₸");
    expect(created.record.analyses.summary?.source).toBe("llm");

    // Доанализ в режиме custom — STT не вызывается повторно
    const more = await runAdditionalAudioAnalysisForActor(
      adminA,
      created.record.id,
      { mode: "custom", customPrompt: "Какая сумма?" },
      { transcribe, analyze }
    );
    expect(more.ok).toBe(true);
    expect(transcribe).toHaveBeenCalledTimes(1);
    if (more.ok) {
      expect(more.record.analyses.summary).toBeDefined();
      expect(more.record.analyses.custom?.answer).toBe("Сумма: 250 000 ₸");
    }

    // Изоляция workspaceId: другой тенант не видит и не может удалить запись
    expect(await listAudioAnalyses(adminB.workspaceId)).toEqual([]);
    const crossDelete = await deleteAudioAnalysisForActor(adminB, created.record.id);
    expect(crossDelete.ok).toBe(false);
    if (!crossDelete.ok) expect(crossDelete.status).toBe(404);

    // viewer не может создавать и удалять
    const viewerCreate = await createAudioAnalysisForActor(viewerA, {
      mode: "summary",
      transcriptText: "Достаточно длинный текст расшифровки встречи",
    });
    expect(viewerCreate.ok).toBe(false);
    if (!viewerCreate.ok) expect(viewerCreate.status).toBe(403);

    const viewerDelete = await deleteAudioAnalysisForActor(viewerA, created.record.id);
    expect(viewerDelete.ok).toBe(false);
    if (!viewerDelete.ok) expect(viewerDelete.status).toBe(403);

    // Свой workspace успешно удаляет
    const del = await deleteAudioAnalysisForActor(adminA, created.record.id);
    expect(del.ok).toBe(true);
    expect(await listAudioAnalyses(adminA.workspaceId)).toEqual([]);
    expect(AUDIO_ANALYSES_STORAGE_KEY).toBe("audio_analyses_store");
  });

  it("требует непустой вопрос в режиме custom и соблюдает rate-limit и CSRF", async () => {
    const emptyPrompt = await createAudioAnalysisForActor(adminA, {
      mode: "custom",
      transcriptText: "Достаточно длинный текст для проверки режима",
      customPrompt: "   ",
    });
    expect(emptyPrompt.ok).toBe(false);
    if (!emptyPrompt.ok) expect(emptyPrompt.status).toBe(400);

    for (let i = 0; i < 20; i += 1) {
      expect(checkAudioAnalysisRateLimit("ws_a:u_a", 1_000_000).allowed).toBe(true);
    }
    const blocked = checkAudioAnalysisRateLimit("ws_a:u_a", 1_000_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    const csrfCross = verifyCookieRequestOrigin(
      new Request("https://maydi.net/api/audio", {
        method: "POST",
        headers: { host: "maydi.net", origin: "https://evil.example" },
      })
    );
    expect(csrfCross.ok).toBe(false);
  });

  it("не теряет параллельно созданную запись при долгом доанализе", async () => {
    const first = await createAudioAnalysisForActor(
      adminA,
      {
        title: "Первая запись",
        mode: "summary",
        transcriptText: "Первая достаточно длинная расшифровка для проверки гонки",
      },
      { analyze: async ({ mode, customPrompt }) => sampleResult(mode, customPrompt ?? null) }
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    let releaseSlowAnalyze!: () => void;
    const analyzeStarted = new Promise<void>((resolve) => {
      releaseSlowAnalyze = resolve;
    });
    let allowFinish!: () => void;
    const waitFinish = new Promise<void>((resolve) => {
      allowFinish = resolve;
    });

    const slowAdditional = runAdditionalAudioAnalysisForActor(
      adminA,
      first.record.id,
      { mode: "tasks" },
      {
        analyze: async ({ mode, customPrompt }) => {
          releaseSlowAnalyze();
          await waitFinish;
          return sampleResult(mode, customPrompt ?? null);
        },
      }
    );

    await analyzeStarted;

    // Параллельно создаём вторую запись, пока идёт LLM-доанализ первой
    const second = await createAudioAnalysisForActor(
      adminA,
      {
        title: "Вторая запись",
        mode: "summary",
        transcriptText: "Вторая достаточно длинная расшифровка для проверки гонки",
      },
      { analyze: async ({ mode, customPrompt }) => sampleResult(mode, customPrompt ?? null) }
    );
    expect(second.ok).toBe(true);

    allowFinish();
    const additionalRes = await slowAdditional;
    expect(additionalRes.ok).toBe(true);

    const all = await listAudioAnalyses(adminA.workspaceId);
    expect(all).toHaveLength(2);
    const updatedFirst = all.find((r) => r.id === first.record.id);
    expect(updatedFirst?.analyses.summary).toBeDefined();
    expect(updatedFirst?.analyses.tasks).toBeDefined();
    if (second.ok) {
      expect(all.some((r) => r.id === second.record.id)).toBe(true);
    }
  });
});
