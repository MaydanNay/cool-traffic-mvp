import { afterEach, describe, expect, it, vi } from "vitest";
import { transcribeAudioForAgent } from "@/lib/agent-client";
import { transcribeLocally } from "@/lib/local-transcribe";

const env = { AUDIO_SERVICE_URL: "http://audio-service:8040/", AUDIO_SERVICE_API_KEY: "k" } as unknown as NodeJS.ProcessEnv;
const audio = Buffer.from("x");
const answer = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("transcribeLocally", () => {
  it("без настроек никуда не обращается", async () => {
    const fetchImpl = answer({ text: "привет" });
    expect(await transcribeLocally(audio, "a.ogg", {} as NodeJS.ProcessEnv, fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("отдаёт текст сервиса", async () => {
    const fetchImpl = answer({ text: " привет " });
    expect(await transcribeLocally(audio, "a.ogg", env, fetchImpl)).toBe("привет");
    expect(vi.mocked(fetchImpl).mock.calls[0]?.[0]).toBe("http://audio-service:8040/v1/audio/transcriptions");
  });

  it("на отказ и пустой текст отвечает null", async () => {
    expect(await transcribeLocally(audio, "a.ogg", env, answer({}, 503))).toBeNull();
    expect(await transcribeLocally(audio, "a.ogg", env, answer({ text: "" }))).toBeNull();
  });
});

describe("transcribeAudioForAgent", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("со своей расшифровкой не обращается к agent", async () => {
    vi.stubEnv("AUDIO_SERVICE_URL", "http://audio-service:8040");
    vi.stubEnv("AUDIO_SERVICE_API_KEY", "k");
    const fetchImpl = answer({ text: "сәлем" });
    vi.stubGlobal("fetch", fetchImpl);
    expect(await transcribeAudioForAgent({ dataBase64: "eA==", filename: "a.ogg" })).toEqual({ ok: true, text: "сәлем" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
