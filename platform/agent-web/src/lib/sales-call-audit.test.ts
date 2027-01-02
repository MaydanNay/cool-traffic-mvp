import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as GET_CALLS_EXPORT } from "@/app/api/crm/audit/calls/export/route";
import { DELETE as DELETE_CALL, GET as GET_CALL_DETAIL } from "@/app/api/crm/audit/calls/[id]/route";
import { GET as GET_CALLS, POST as POST_CALL } from "@/app/api/crm/audit/calls/route";
import * as agentClient from "@/lib/agent-client";
import {
  AGENT_ADMIN_COOKIE,
  createPasswordSessionToken,
} from "@/lib/password-auth";
import { prisma } from "./prisma";
import {
  buildWhisperSafeFilename,
  CALL_CHECKLIST_ITEMS,
  clearCallAuditRateLimit,
  createCallAuditForActor,
  DEMO_CALL_TRANSCRIPT_SAMPLE,
  detectAudioMagicBytes,
  fallbackEvaluateCall,
  maskCallPiiForLlm,
  MAX_CALL_AUDIO_BYTES,
  parseLlmCallAuditJson,
  sanitizeDisplayFilename,
  validateCallAudioFile,
  verifyCookieRequestOrigin,
} from "./sales-call-audit-service";
import { clearWorkspaceModuleCache } from "./workspace-modules";

function makeWavBuffer(payloadBytes = 16): Buffer {
  const buf = Buffer.alloc(12 + payloadBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(4 + payloadBytes, 4);
  buf.write("WAVE", 8, "ascii");
  return buf;
}

function makeMp3Id3Buffer(): Buffer {
  return Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x10", "binary"), Buffer.alloc(32)]);
}

function makeMp3FrameBuffer(): Buffer {
  // Валидный заголовок MPEG-1 Layer III (0xFF 0xFB 0x90 0x00)
  return Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00]);
}

function makeOggBuffer(): Buffer {
  return Buffer.concat([Buffer.from("OggS", "ascii"), Buffer.alloc(16)]);
}

function makeM4aBuffer(): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write("ftyp", 4, "ascii");
  buf.write("M4A ", 8, "ascii");
  return buf;
}

function makeWebmBuffer(): Buffer {
  return Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00]);
}

function makeFlacBuffer(): Buffer {
  return Buffer.concat([Buffer.from("fLaC", "ascii"), Buffer.alloc(16)]);
}

describe("Модуль AI-аудита звонков (sales_ai_audit)", () => {
  const prevEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    clearWorkspaceModuleCache();
    clearCallAuditRateLimit();
    for (const key of [
      "CRM_SERVICE_TOKEN",
      "AGENT_ADMIN_EMAIL",
      "AGENT_ADMIN_PASSWORD",
      "AGENT_SESSION_SECRET",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
    ]) {
      prevEnv[key] = process.env[key];
    }
    process.env.CRM_SERVICE_TOKEN = "crm-svc-token";
    process.env.AGENT_ADMIN_EMAIL = "owner@maydi.kz";
    process.env.AGENT_ADMIN_PASSWORD = "strong-test-password-123";
    process.env.AGENT_SESSION_SECRET = "test-session-secret-key-at-least-32-chars";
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

  it("валидирует аудиофайлы по magic bytes, размеру и отклоняет подмену формата", () => {
    expect(detectAudioMagicBytes(makeMp3Id3Buffer())).toBe("mp3");
    expect(detectAudioMagicBytes(makeMp3FrameBuffer())).toBe("mp3");
    expect(detectAudioMagicBytes(makeWavBuffer())).toBe("wav");
    expect(detectAudioMagicBytes(makeOggBuffer())).toBe("ogg");
    expect(detectAudioMagicBytes(makeM4aBuffer())).toBe("m4a");
    expect(detectAudioMagicBytes(makeWebmBuffer())).toBe("webm");
    expect(detectAudioMagicBytes(makeFlacBuffer())).toBe("flac");

    expect(validateCallAudioFile(makeWavBuffer(), "call.wav").ok).toBe(true);
    expect(validateCallAudioFile(makeOggBuffer(), "voice.oga").ok).toBe(true);
    expect(validateCallAudioFile(makeMp3Id3Buffer(), "record.mp3").ok).toBe(true);
    expect(validateCallAudioFile(makeM4aBuffer(), "record.mp4").ok).toBe(true);

    // HTML под видом .mp3
    const fakeMp3 = validateCallAudioFile(Buffer.from("<script>alert(1)</script>"), "evil.mp3");
    expect(fakeMp3.ok).toBe(false);
    if (!fakeMp3.ok) expect(fakeMp3.status).toBe(400);

    // Несоответствие расширения и содержимого
    const mismatch = validateCallAudioFile(makeWavBuffer(), "not-really.mp3");
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.status).toBe(400);

    // Пустой файл
    const empty = validateCallAudioFile(Buffer.alloc(0), "empty.mp3");
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.status).toBe(400);

    // Слишком большой файл (> 10 МБ)
    const tooBig = validateCallAudioFile(
      Buffer.alloc(MAX_CALL_AUDIO_BYTES + 1),
      "huge.wav"
    );
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.status).toBe(413);
  });

  it("очищает имя файла от traversal и генерирует UUID-имя для Whisper", () => {
    expect(sanitizeDisplayFilename("../../etc/passwd.mp3")).toBe("passwd.mp3");
    expect(sanitizeDisplayFilename("..\\..\\secret\\call.wav")).toBe("call.wav");
    expect(sanitizeDisplayFilename("..")).toBe("call-audio.mp3");

    const safe = buildWhisperSafeFilename("mp3");
    expect(safe).toMatch(/^[0-9a-f-]{36}\.mp3$/);
  });

  it("maskCallPiiForLlm скрывает телефоны/email, но не портит крупные суммы в ₸", () => {
    const masked = maskCallPiiForLlm(
      "Бюджет 15 000 000 ₸ или 12 500 000 тенге. Телефон +7 (701) 123-45-67, запасной 87011234567, почта lead@example.kz"
    );
    expect(masked).toContain("15 000 000 ₸");
    expect(masked).toContain("12 500 000 тенге");
    expect(masked).toContain("[PHONE]");
    expect(masked).toContain("[EMAIL]");
    expect(masked).not.toContain("701");
    expect(masked).not.toContain("lead@example.kz");
  });

  it("при выбранном managerId всегда сохраняет каноническое имя из БД", async () => {
    vi.spyOn(prisma.tenantUser, "findFirst").mockResolvedValue({
      id: "mgr-real",
      name: "Дамир Сериков",
    } as never);
    const createSpy = vi.spyOn(prisma.salesCallAudit, "create").mockResolvedValue({
      id: "call-mgr",
      workspaceId: "tenant_a",
      managerId: "mgr-real",
      managerName: "Дамир Сериков",
    } as never);

    const res = await createCallAuditForActor({
      actor: {
        workspaceId: "tenant_a",
        userId: "admin-1",
        email: "admin@maydi.kz",
        role: "admin",
      },
      transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE,
      managerId: "mgr-real",
      managerName: "Айгерим (демо)",
      evaluator: vi.fn().mockResolvedValue(fallbackEvaluateCall(DEMO_CALL_TRANSCRIPT_SAMPLE, "clinic")),
    });

    expect(res.ok).toBe(true);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          managerId: "mgr-real",
          managerName: "Дамир Сериков",
        }),
      })
    );
  });

  it("маскирует PII перед передачей в evaluator и корректно разбирает JSON / fallback", async () => {
    const fb = fallbackEvaluateCall(DEMO_CALL_TRANSCRIPT_SAMPLE, "clinic");
    expect(fb.checklist).toHaveLength(CALL_CHECKLIST_ITEMS.length);
    expect(fb.isLostOpportunity).toBe(true);
    expect(fb.score).toBeLessThan(70);
    expect(fb.dialogue.length).toBeGreaterThanOrEqual(4);
    expect(fb.mistakes.length).toBeGreaterThanOrEqual(1);

    // Невалидный JSON -> fallback
    expect(parseLlmCallAuditJson("невалидный json", fb).score).toBe(fb.score);

    // Валидный JSON с markdown-обёрткой
    const parsed = parseLlmCallAuditJson(
      '```json\n{"score": 88, "isLostOpportunity": false, "dialogue": [{"speaker": "manager", "text": "Добрый день!"}], "checklist": [{"key": "greeting", "status": "ok", "score": 15, "comment": "Отлично"}], "mistakes": [], "missedObjections": [], "summary": "Хороший звонок", "recommendations": ["Закрыть на встречу"]}\n```',
      fb
    );
    expect(parsed.score).toBe(88);
    expect(parsed.isLostOpportunity).toBe(false);
    expect(parsed.checklist).toHaveLength(CALL_CHECKLIST_ITEMS.length);

    const evaluator = vi.fn().mockResolvedValue(parsed);
    const createSpy = vi.spyOn(prisma.salesCallAudit, "create").mockResolvedValue({
      id: "call-1",
      workspaceId: "tenant_a",
    } as never);

    const res = await createCallAuditForActor({
      actor: {
        workspaceId: "tenant_a",
        userId: "admin-1",
        email: "admin@maydi.kz",
        role: "admin",
      },
      transcriptText:
        "Клиент: Мой телефон +7 (701) 123-45-67 и почта test@example.com. Подскажите стоимость имплантации?",
      checklistPreset: "clinic",
      evaluator,
    });

    expect(res.ok).toBe(true);
    expect(evaluator).toHaveBeenCalledWith(
      expect.objectContaining({
        maskedTranscript: expect.stringContaining("[PHONE]"),
      })
    );
    expect(evaluator).toHaveBeenCalledWith(
      expect.objectContaining({
        maskedTranscript: expect.stringContaining("[EMAIL]"),
      })
    );
    const passed = evaluator.mock.calls[0]?.[0]?.maskedTranscript as string;
    expect(passed).not.toContain("701");
    expect(passed).not.toContain("test@example.com");
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("изоляция тенантов, RBAC и выключенный модуль sales_ai_audit", async () => {
    // Чужой workspaceId -> 403
    const rCross = await GET_CALLS(
      new Request("http://localhost/api/crm/audit/calls?workspaceId=tenant_b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rCross.status).toBe(403);
    expect(rCross.headers.get("cache-control")).toBe("no-store");
    expect(rCross.headers.get("x-content-type-options")).toBe("nosniff");

    // Модуль выключен -> 403
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: false,
      config: null,
    } as never);
    const rDisabled = await GET_CALLS(
      new Request("http://localhost/api/crm/audit/calls?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rDisabled.status).toBe(403);

    // Модуль включён: viewer и manager не могут POST/DELETE, чужой call -> 404
    clearWorkspaceModuleCache();
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);

    for (const role of ["viewer", "manager"] as const) {
      const rPost = await POST_CALL(
        new Request("http://localhost/api/crm/audit/calls", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer crm-svc-token",
            "X-Crm-Workspace-Id": "tenant_a",
            "X-Crm-Role": role,
          },
          body: JSON.stringify({ transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE }),
        })
      );
      expect(rPost.status).toBe(403);

      const rDel = await DELETE_CALL(
        new Request("http://localhost/api/crm/audit/calls/c1", {
          method: "DELETE",
          headers: {
            Authorization: "Bearer crm-svc-token",
            "X-Crm-Workspace-Id": "tenant_a",
            "X-Crm-Role": role,
          },
        }),
        { params: Promise.resolve({ id: "c1" }) }
      );
      expect(rDel.status).toBe(403);
    }

    vi.spyOn(prisma.salesCallAudit, "findUnique").mockResolvedValue({
      id: "call-b",
      workspaceId: "tenant_b",
      managerId: "mgr-b",
    } as never);

    const rForeignDetail = await GET_CALL_DETAIL(
      new Request("http://localhost/api/crm/audit/calls/call-b", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      }),
      { params: Promise.resolve({ id: "call-b" }) }
    );
    expect(rForeignDetail.status).toBe(404);
  });

  it("CSRF-защита cookie-запросов: чужой Origin отклоняется с 403", async () => {
    const token = createPasswordSessionToken("owner@maydi.kz");
    const rBadOrigin = await POST_CALL(
      new Request("https://agent.maydi.net/api/crm/audit/calls", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "agent.maydi.net",
          Origin: "https://evil.example",
          Cookie: `${AGENT_ADMIN_COOKIE}=${token}`,
        },
        body: JSON.stringify({ transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE }),
      })
    );
    expect(rBadOrigin.status).toBe(403);

    const rBadDelete = await DELETE_CALL(
      new Request("https://agent.maydi.net/api/crm/audit/calls/c1", {
        method: "DELETE",
        headers: {
          Host: "agent.maydi.net",
          "Sec-Fetch-Site": "cross-site",
          Cookie: `${AGENT_ADMIN_COOKIE}=${token}`,
        },
      }),
      { params: Promise.resolve({ id: "c1" }) }
    );
    expect(rBadDelete.status).toBe(403);

    // Без Origin, но с чужим Referer -> 403
    const rBadReferer = verifyCookieRequestOrigin(
      new Request("https://agent.maydi.net/api/crm/audit/calls", {
        method: "POST",
        headers: {
          Host: "agent.maydi.net",
          Referer: "https://evil.example/page",
        },
      })
    );
    expect(rBadReferer.ok).toBe(false);
    if (!rBadReferer.ok) expect(rBadReferer.status).toBe(403);

    // Origin совпадает с AGENT_PUBLIC_URL -> разрешён
    const prevPub = process.env.AGENT_PUBLIC_URL;
    process.env.AGENT_PUBLIC_URL = "https://agent.ai-pro-school.kz";
    try {
      const rAllowedPub = verifyCookieRequestOrigin(
        new Request("http://127.0.0.1:3003/api/crm/audit/calls", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:3003",
            Origin: "https://agent.ai-pro-school.kz",
          },
        })
      );
      expect(rAllowedPub.ok).toBe(true);
    } finally {
      if (prevPub === undefined) delete process.env.AGENT_PUBLIC_URL;
      else process.env.AGENT_PUBLIC_URL = prevPub;
    }
  });

  it("POST JSON больше 64 КБ отклоняется с 413", async () => {
    const huge = JSON.stringify({ transcriptText: "а".repeat(70 * 1024) });
    const res = await POST_CALL(
      new Request("http://localhost/api/crm/audit/calls", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: huge,
      })
    );
    expect(res.status).toBe(413);
  });

  it("rate-limit: после 15 запросов возвращает 429 и Retry-After", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);
    vi.spyOn(prisma.salesCallAudit, "create").mockResolvedValue({
      id: "call-rl",
      workspaceId: "tenant_a",
    } as never);

    for (let i = 0; i < 15; i += 1) {
      const r = await POST_CALL(
        new Request("http://localhost/api/crm/audit/calls", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer crm-svc-token",
            "X-Crm-Workspace-Id": "tenant_a",
            "X-Crm-User-Id": "admin-rl",
            "X-Crm-Role": "admin",
          },
          body: JSON.stringify({ transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE }),
        })
      );
      expect(r.status).toBe(201);
    }

    const rLimited = await POST_CALL(
      new Request("http://localhost/api/crm/audit/calls", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-User-Id": "admin-rl",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({ transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE }),
      })
    );
    expect(rLimited.status).toBe(429);
    expect(Number(rLimited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("успешная загрузка multipart/form-data WAV-аудио через mock Whisper", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);
    const transcribeSpy = vi
      .spyOn(agentClient, "transcribeAudioForAgent")
      .mockResolvedValue({ ok: true, text: DEMO_CALL_TRANSCRIPT_SAMPLE });
    const createSpy = vi.spyOn(prisma.salesCallAudit, "create").mockResolvedValue({
      id: "call-wav",
      workspaceId: "tenant_a",
      filename: "demo.wav",
      score: 40,
      isLostOpportunity: true,
    } as never);

    const form = new FormData();
    form.append("workspaceId", "tenant_a");
    form.append("checklistPreset", "clinic");
    form.append("estimatedDealKzt", "250000");
    form.append("managerName", "Айгерим");
    form.append(
      "audio",
      new File([new Uint8Array(makeWavBuffer(64))], "../../demo.wav", {
        type: "audio/wav",
      })
    );

    const res = await POST_CALL(
      new Request("http://localhost/api/crm/audit/calls", {
        method: "POST",
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-User-Id": "admin-wav",
          "X-Crm-Role": "admin",
        },
        body: form,
      })
    );
    expect(res.status).toBe(201);
    expect(transcribeSpy).toHaveBeenCalledTimes(1);
    const passedFilename = transcribeSpy.mock.calls[0]?.[0]?.filename || "";
    expect(passedFilename).toMatch(/^[0-9a-f-]{36}\.wav$/);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          filename: "demo.wav",
          mimeType: "audio/wav",
          estimatedLossKzt: 250000,
        }),
      })
    );
  });

  it("CSV-экспорт защищён от формульных инъекций и выставляет заголовки безопасности", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: null,
    } as never);
    vi.spyOn(prisma.salesCallAudit, "findMany").mockResolvedValue([
      {
        id: "call-csv",
        createdAt: new Date("2026-12-28T10:00:00Z"),
        managerId: null,
        managerName: "=CMD('calc')",
        clientLabel: "+evil",
        checklistPreset: "clinic",
        score: 35,
        isLostOpportunity: true,
        estimatedLossKzt: 250000,
        checklistJson: [],
        missedObjections: ["Дорого"],
        summary: "=HYPERLINK(\"http://evil\")",
        recommendations: ["@drop"],
      },
    ] as never);

    const res = await GET_CALLS_EXPORT(
      new Request("http://localhost/api/crm/audit/calls/export?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("attachment;");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");

    const text = await res.text();
    expect(text).toContain("\"'=CMD('calc')\"");
    expect(text).toContain("\"'+evil\"");
    expect(text).toContain("\"'=HYPERLINK");
    expect(text).toContain("\"'@drop\"");
  });
});
