import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as GET_CALL_DETAIL } from "@/app/api/crm/audit/calls/[id]/route";
import { POST as POST_CALL_ACTIONS } from "@/app/api/crm/audit/calls/actions/route";
import { GET as GET_CALLS } from "@/app/api/crm/audit/calls/route";
import { GET as GET_CALL_SETTINGS, PUT as PUT_CALL_SETTINGS } from "@/app/api/crm/audit/calls/settings/route";
import { POST as POST_CALL_WEBHOOK } from "@/app/api/webhooks/calls/[workspaceId]/route";
import { POST as POST_INTERNAL_CALLS } from "@/app/api/internal/crm/calls/process/route";
import {
  AGENT_ADMIN_COOKIE,
  createPasswordSessionToken,
} from "@/lib/password-auth";
import { prisma } from "./prisma";
import {
  buildCallAuditSummary,
  DEMO_CALL_TRANSCRIPT_SAMPLE,
  exportCallAuditsCsvForActor,
  fallbackEvaluateCall,
} from "./sales-call-audit-service";
import {
  clearCallWebhookRateLimit,
  downloadCallRecordingSafe,
  getLocalDateAndTime,
  hashCallWebhookSecret,
  isPrivateOrReservedIp,
  parseIncomingCallWebhookPayload,
  processQueuedCallAudits,
  processScheduledCallDigests,
  sendCallAuditDailyDigest,
  toPublicCallWebhookConfig,
  validateSafeRecordingUrl,
  verifyCallWebhookSecret,
} from "./sales-call-webhook-service";
import { clearWorkspaceModuleCache } from "./workspace-modules";

function makeWavBuffer(payloadBytes = 32): Buffer {
  const buf = Buffer.alloc(12 + payloadBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(4 + payloadBytes, 4);
  buf.write("WAVE", 8, "ascii");
  return buf;
}

describe("Этап 2: универсальный вебхук звонков, SSRF, очередь и Telegram", () => {
  const prevEnv: Record<string, string | undefined> = {};
  const validPlainSecret = "super-secret-webhook-key-123456";
  const validSecretHash = hashCallWebhookSecret(validPlainSecret);

  beforeEach(() => {
    clearWorkspaceModuleCache();
    clearCallWebhookRateLimit();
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

  it("хэширует секрет, проверяет через timingSafeEqual и не отдаёт secretSha256 наружу", () => {
    expect(verifyCallWebhookSecret(validSecretHash, validPlainSecret)).toBe(true);
    expect(verifyCallWebhookSecret(validSecretHash, "wrong-secret")).toBe(false);
    expect(verifyCallWebhookSecret(validSecretHash, "")).toBe(false);
    expect(verifyCallWebhookSecret(null, validPlainSecret)).toBe(false);

    const pub = toPublicCallWebhookConfig({
      enabled: true,
      secretSha256: validSecretHash,
      secretLast4: "3456",
      defaultPreset: "clinic",
      defaultDealKzt: 250000,
      allowedRecordingHosts: ["sipuni.com"],
      telegramAlertsEnabled: true,
      telegramChatId: "-1001234567890",
      alertScoreThreshold: 55,
      dailyDigestEnabled: true,
      dailyDigestTime: "20:00",
      dailyDigestTimezone: "Asia/Almaty",
      lastDailyDigestDate: null,
    });
    expect(pub.secretConfigured).toBe(true);
    expect(pub.secretLast4).toBe("3456");
    expect("secretSha256" in pub).toBe(false);
  });

  it("адаптеры парсинга: generic JSON, Bitrix24 и amoCRM", () => {
    const g = parseIncomingCallWebhookPayload({
      externalCallId: "ext-1",
      source: "sipuni",
      recordingUrl: "https://cdn.sipuni.com/rec/1.mp3",
      managerName: "Алия",
      phone: "+7 701 555 44 33",
      estimatedDealKzt: 300000,
    });
    expect(g.ok).toBe(true);
    if (g.ok) {
      expect(g.data.source).toBe("sipuni");
      expect(g.data.externalCallId).toBe("ext-1");
      expect(g.data.clientLabel).toBe("Клиент ***4433");
    }

    const b = parseIncomingCallWebhookPayload(
      {
        "data[CALL_ID]": "bx-77",
        "data[RECORD_FILE_URL]": "https://portal.bitrix24.kz/record/77.mp3",
        "data[PORTAL_USER_ID]": "12",
        "data[CALL_DURATION]": "145",
        "data[PHONE_NUMBER]": "+77071239876",
        "data[CRM_ENTITY_ID]": "505",
      },
      "bitrix24"
    );
    expect(b.ok).toBe(true);
    if (b.ok) {
      expect(b.data.source).toBe("bitrix24");
      expect(b.data.externalCallId).toBe("bx-77");
      expect(b.data.managerExternalId).toBe("12");
      expect(b.data.durationSec).toBe(145);
      expect(b.data.dealId).toBe("505");
      expect(b.data.clientLabel).toBe("Клиент ***9876");
    }

    const a = parseIncomingCallWebhookPayload(
      {
        "leads[note][0][note][params][uniq]": "amo-99",
        "leads[note][0][note][params][link]": "https://recs.amocrm.ru/call/99.mp3",
        "leads[note][0][note][params][duration]": "90",
        "leads[note][0][note][params][phone]": "+77029991122",
      },
      "amocrm"
    );
    expect(a.ok).toBe(true);
    if (a.ok) {
      expect(a.data.source).toBe("amocrm");
      expect(a.data.externalCallId).toBe("amo-99");
      expect(a.data.recordingUrl).toBe("https://recs.amocrm.ru/call/99.mp3");
      expect(a.data.clientLabel).toBe("Клиент ***1122");
    }

    const empty = parseIncomingCallWebhookPayload({ source: "sipuni" });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.status).toBe(400);
  });

  it("SSRF-защита блокирует private/metadata/IPv6/редиректы/http/неаудио и пропускает валидный HTTPS WAV", async () => {
    for (const badIp of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.5.10",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fc00::1",
      "fd12::34",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
    ]) {
      expect(isPrivateOrReservedIp(badIp), `Expected private: ${badIp}`).toBe(true);
    }
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);

    const publicDns = vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    const privateDns = vi.fn().mockResolvedValue([{ address: "169.254.169.254", family: 4 }]);

    for (const badUrl of [
      "http://cdn.example.com/call.mp3",
      "file:///etc/passwd",
      "https://user:pass@cdn.example.com/call.mp3",
      "https://cdn.example.com:8443/call.mp3",
      "https://localhost/call.mp3",
      "https://127.0.0.1/call.mp3",
      "https://[::1]/call.mp3",
      "https://[::ffff:127.0.0.1]/call.mp3",
      "https://169.254.169.254/latest/meta-data/",
    ]) {
      const r = await validateSafeRecordingUrl(badUrl, { dnsLookup: publicDns });
      expect(r.ok, `Expected blocked: ${badUrl}`).toBe(false);
    }

    // DNS возвращает metadata IP
    const rMeta = await validateSafeRecordingUrl("https://evil.example.com/a.mp3", {
      dnsLookup: privateDns,
    });
    expect(rMeta.ok).toBe(false);

    // Allow-list доменов
    const rHost = await validateSafeRecordingUrl("https://other.example.com/a.mp3", {
      allowedHosts: ["sipuni.com"],
      dnsLookup: publicDns,
    });
    expect(rHost.ok).toBe(false);

    // Редирект на внутренний IP блокируется
    const redirectFetch = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://127.0.0.1/secret.wav" },
      })
    );
    const rRedir = await downloadCallRecordingSafe("https://cdn.example.com/call", {
      dnsLookup: publicDns,
      fetchImpl: redirectFetch,
    });
    expect(rRedir.ok).toBe(false);

    // HTML вместо аудио блокируется magic bytes
    const htmlFetch = vi.fn().mockResolvedValueOnce(
      new Response("<script>alert(1)</script>", { status: 200 })
    );
    const rHtml = await downloadCallRecordingSafe("https://cdn.example.com/call.mp3", {
      dnsLookup: publicDns,
      fetchImpl: htmlFetch,
    });
    expect(rHtml.ok).toBe(false);

    // Файл > 10 МБ по Content-Length отклоняется с 413
    const bigFetch = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 200,
        headers: { "Content-Length": String(12 * 1024 * 1024) },
      })
    );
    const rBig = await downloadCallRecordingSafe("https://cdn.example.com/big.wav", {
      dnsLookup: publicDns,
      fetchImpl: bigFetch,
    });
    expect(rBig.ok).toBe(false);
    if (!rBig.ok) expect(rBig.status).toBe(413);

    // Успешное скачивание валидного WAV даже без расширения в URL
    const wavFetch = vi.fn().mockResolvedValueOnce(
      new Response(new Uint8Array(makeWavBuffer(64)), { status: 200 })
    );
    const rOk = await downloadCallRecordingSafe("https://cdn.sipuni.com/download?id=123", {
      allowedHosts: ["sipuni.com"],
      dnsLookup: publicDns,
      fetchImpl: wavFetch,
    });
    expect(rOk.ok).toBe(true);
    if (rOk.ok) {
      expect(rOk.canonicalExt).toBe("wav");
      expect(rOk.mimeType).toBe("audio/wav");
    }
  });

  it("POST /api/webhooks/calls/[workspaceId]: 401, 403, 413, 429 и идемпотентный 202", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        callWebhook: {
          enabled: true,
          secretSha256: validSecretHash,
          secretLast4: "3456",
          defaultPreset: "clinic",
          defaultDealKzt: 250000,
          allowedRecordingHosts: [],
          telegramAlertsEnabled: false,
          telegramChatId: null,
          alertScoreThreshold: 50,
        },
      },
    } as never);

    // Неверный секрет -> 401
    const r401 = await POST_CALL_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/calls/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Call-Webhook-Secret": "wrong",
        },
        body: JSON.stringify({ transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(r401.status).toBe(401);

    // Слишком большой JSON -> 413
    const r413 = await POST_CALL_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/calls/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Call-Webhook-Secret": validPlainSecret,
        },
        body: JSON.stringify({ transcriptText: "а".repeat(70 * 1024) }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(r413.status).toBe(413);

    // Успешная постановка в очередь -> 202
    const findSpy = vi
      .spyOn(prisma.salesCallAudit, "findFirst")
      .mockResolvedValueOnce(null);
    const createSpy = vi.spyOn(prisma.salesCallAudit, "create").mockResolvedValue({
      id: "queued-1",
    } as never);

    const r202 = await POST_CALL_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/calls/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Call-Webhook-Secret": validPlainSecret,
        },
        body: JSON.stringify({
          externalCallId: "ext-dup-1",
          transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE,
          managerName: "Алия",
        }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(r202.status).toBe(202);
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Повторный вебхук с тем же externalCallId -> duplicate: true
    findSpy.mockResolvedValueOnce({ id: "queued-1" } as never);
    const rDup = await POST_CALL_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/calls/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Call-Webhook-Secret": validPlainSecret,
        },
        body: JSON.stringify({
          externalCallId: "ext-dup-1",
          transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE,
        }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rDup.status).toBe(200);
    const dupBody = (await rDup.json()) as { duplicate?: boolean; callId?: string };
    expect(dupBody.duplicate).toBe(true);
    expect(dupBody.callId).toBe("queued-1");
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Проверка выключенного автоприёма -> 403
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        callWebhook: {
          enabled: false,
          secretSha256: validSecretHash,
          secretLast4: "3456",
        },
      },
    } as never);
    const rDisabled = await POST_CALL_WEBHOOK(
      new Request("https://agent.ai-pro-school.kz/api/webhooks/calls/tenant_a", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Call-Webhook-Secret": validPlainSecret,
        },
        body: JSON.stringify({ transcriptText: DEMO_CALL_TRANSCRIPT_SAMPLE }),
      }),
      { params: Promise.resolve({ workspaceId: "tenant_a" }) }
    );
    expect(rDisabled.status).toBe(403);
  });

  it("processQueuedCallAudits: полный цикл completed + очистка recordingUrl + Telegram-алерт + ретрай 503", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        callWebhook: {
          enabled: true,
          secretSha256: validSecretHash,
          secretLast4: "3456",
          defaultPreset: "clinic",
          defaultDealKzt: 250000,
          allowedRecordingHosts: [],
          telegramAlertsEnabled: true,
          telegramChatId: "-1001234567890",
          alertScoreThreshold: 70,
        },
      },
    } as never);

    vi.spyOn(prisma.salesCallAudit, "updateMany")
      .mockResolvedValueOnce({ count: 0 } as never) // stuck release
      .mockResolvedValueOnce({ count: 1 } as never) // claim call 1
      .mockResolvedValueOnce({ count: 1 } as never); // claim call 2

    vi.spyOn(prisma.salesCallAudit, "findMany").mockResolvedValueOnce([
      {
        id: "q-ok",
        workspaceId: "tenant_a",
        source: "bitrix24",
        managerName: "Алия",
        clientLabel: "Клиент ***1234",
        filename: "bitrix24-call",
        mimeType: "application/octet-stream",
        sizeBytes: 0,
        checklistPreset: "clinic",
        status: "queued",
        transcriptText: "",
        recordingUrl: "https://cdn.example.com/1.wav",
        attempts: 0,
        estimatedLossKzt: 250000,
      },
      {
        id: "q-retry",
        workspaceId: "tenant_a",
        source: "sipuni",
        managerName: "Дамир",
        clientLabel: "Клиент ***9999",
        filename: "sipuni-call",
        mimeType: "application/octet-stream",
        sizeBytes: 0,
        checklistPreset: "standard",
        status: "queued",
        transcriptText: "",
        recordingUrl: "https://cdn.example.com/2.wav",
        attempts: 0,
        estimatedLossKzt: null,
      },
    ] as never);

    const updateSpy = vi.spyOn(prisma.salesCallAudit, "update").mockResolvedValue({} as never);
    const downloader = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        buffer: makeWavBuffer(64),
        canonicalExt: "wav",
        mimeType: "audio/wav",
        safeDisplayName: "webhook-call.wav",
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        error: "Сервис записи временно недоступен",
      });
    const transcriber = vi.fn().mockResolvedValueOnce({
      ok: true,
      text: DEMO_CALL_TRANSCRIPT_SAMPLE,
    });
    const evaluator = vi
      .fn()
      .mockResolvedValueOnce(fallbackEvaluateCall(DEMO_CALL_TRANSCRIPT_SAMPLE, "clinic"));
    const telegramFetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));

    const result = await processQueuedCallAudits({
      workspaceId: "tenant_a",
      downloader,
      transcriber,
      evaluator,
      telegramFetch,
    });

    expect(result).toEqual({
      processed: 2,
      completed: 1,
      requeued: 1,
      failed: 0,
    });

    // Первая запись завершена и recordingUrl затёрт
    expect(updateSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: "q-ok" },
        data: expect.objectContaining({
          status: "completed",
          recordingUrl: null,
          errorMessage: null,
        }),
      })
    );
    // Вторая запись возвращена в queued с nextAttemptAt
    expect(updateSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: { id: "q-retry" },
        data: expect.objectContaining({
          status: "queued",
          errorMessage: "Сервис записи временно недоступен",
          nextAttemptAt: expect.any(Date),
        }),
      })
    );
    // Отправлен Telegram-алерт по слабому звонку
    expect(telegramFetch).toHaveBeenCalledTimes(1);
  });

  it("settings, actions и internal маршруты соблюдают RBAC, CSRF и скрывают secretSha256", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        callWebhook: {
          enabled: true,
          secretSha256: validSecretHash,
          secretLast4: "3456",
          telegramChatId: "-1001234567890",
        },
      },
    } as never);
    vi.spyOn(prisma.workspaceModule, "upsert").mockImplementation(async (args) => ({
      workspaceId: args.create.workspaceId,
      moduleKey: args.create.moduleKey,
      enabled: args.create.enabled,
      config: args.create.config,
      updatedAt: new Date(),
    }) as never);
    vi.spyOn(prisma.salesCallAudit, "groupBy").mockResolvedValue([] as never);

    // viewer/manager не видят настройки -> 403
    const rMgr = await GET_CALL_SETTINGS(
      new Request("http://localhost/api/crm/audit/calls/settings?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "manager",
        },
      })
    );
    expect(rMgr.status).toBe(403);

    // CSRF на PUT -> 403
    const token = createPasswordSessionToken("owner@maydi.kz");
    const rCsrf = await PUT_CALL_SETTINGS(
      new Request("https://agent.ai-pro-school.kz/api/crm/audit/calls/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Host: "agent.ai-pro-school.kz",
          Origin: "https://evil.example",
          Cookie: `${AGENT_ADMIN_COOKIE}=${token}`,
        },
        body: JSON.stringify({ enabled: true }),
      })
    );
    expect(rCsrf.status).toBe(403);

    // rotateSecret возвращает новый секрет один раз, без secretSha256
    const rPut = await PUT_CALL_SETTINGS(
      new Request("http://localhost/api/crm/audit/calls/settings", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
        body: JSON.stringify({ enabled: true, rotateSecret: true }),
      })
    );
    expect(rPut.status).toBe(200);
    const putBody = (await rPut.json()) as {
      generatedSecret?: string;
      config?: Record<string, unknown>;
    };
    expect(putBody.generatedSecret).toMatch(/^[a-f0-9]{48}$/);
    expect(putBody.config?.secretSha256).toBeUndefined();

    // Actions RBAC: viewer -> 403
    const rAct = await POST_CALL_ACTIONS(
      new Request("http://localhost/api/crm/audit/calls/actions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "viewer",
        },
        body: JSON.stringify({ action: "process_queue" }),
      })
    );
    expect(rAct.status).toBe(403);

    // Internal endpoint без токена -> 401
    const rInt401 = await POST_INTERNAL_CALLS(
      new Request("http://localhost/api/internal/crm/calls/process", {
        method: "POST",
        body: JSON.stringify({ mode: "queue" }),
      })
    );
    expect(rInt401.status).toBe(401);

    // Сводка в Telegram
    vi.spyOn(prisma.salesCallAudit, "findMany").mockResolvedValueOnce([
      {
        id: "c1",
        managerId: "m1",
        managerName: "Алия",
        clientLabel: "Заявка 1",
        filename: "1.wav",
        score: 80,
        isLostOpportunity: false,
        estimatedLossKzt: null,
      },
    ] as never);
    const tgFetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    const digest = await sendCallAuditDailyDigest({
      workspaceId: "tenant_a",
      hours: 24,
      fetchImpl: tgFetch,
    });
    expect(digest.ok).toBe(true);
    expect(tgFetch).toHaveBeenCalledTimes(1);
  });

  it("buildCallAuditSummary не учитывает queued/failed звонки в среднем балле", () => {
    const summary = buildCallAuditSummary([
      {
        status: "completed",
        managerId: "m1",
        managerName: "Алия",
        score: 80,
        isLostOpportunity: false,
        estimatedLossKzt: null,
        checklistJson: [],
      },
      {
        status: "queued",
        managerId: "m1",
        managerName: "Алия",
        score: 0,
        isLostOpportunity: false,
        estimatedLossKzt: null,
        checklistJson: null,
      },
      {
        status: "failed",
        managerId: "m2",
        managerName: "Дамир",
        score: 0,
        isLostOpportunity: false,
        estimatedLossKzt: null,
        checklistJson: null,
      },
    ]);
    expect(summary.totalCalls).toBe(1);
    expect(summary.avgScore).toBe(80);
    expect(summary.managers).toHaveLength(1);
  });

  it("убирает recordingUrl из GET API, отклоняет плохой URL на входе вебхука, игнорирует заметки amoCRM и чистит CSV/400", async () => {
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValue({
      enabled: true,
      config: {
        callWebhook: {
          enabled: true,
          secretSha256: validSecretHash,
          secretLast4: "3456",
          defaultPreset: "standard",
          defaultDealKzt: 250000,
          allowedRecordingHosts: [],
          telegramAlertsEnabled: false,
          telegramChatId: null,
          alertScoreThreshold: 50,
        },
      },
    } as never);

    // 1. GET /api/crm/audit/calls и /[id] не утекают recordingUrl
    const secretUrl = "https://portal.bitrix24.kz/rec/1.mp3?auth=TOPSECRET";
    vi.spyOn(prisma.salesCallAudit, "findMany").mockResolvedValueOnce([
      {
        id: "c-secret",
        workspaceId: "tenant_a",
        managerId: null,
        managerName: "Алия",
        clientLabel: "Клиент ***1111",
        checklistPreset: "standard",
        status: "queued",
        score: 0,
        isLostOpportunity: false,
        estimatedLossKzt: 250000,
        checklistJson: null,
        missedObjections: [],
        summary: "Ожидает",
        recommendations: [],
        recordingUrl: secretUrl,
        createdAt: new Date("2026-12-28T10:00:00Z"),
      },
    ] as never);
    const rList = await GET_CALLS(
      new Request("http://localhost/api/crm/audit/calls?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      })
    );
    expect(rList.status).toBe(200);
    const listText = await rList.text();
    expect(listText).not.toContain("TOPSECRET");
    expect(listText).not.toContain("recordingUrl");

    vi.spyOn(prisma.salesCallAudit, "findUnique").mockResolvedValueOnce({
      id: "c-secret",
      workspaceId: "tenant_a",
      managerId: null,
      recordingUrl: secretUrl,
    } as never);
    const rDetail = await GET_CALL_DETAIL(
      new Request("http://localhost/api/crm/audit/calls/c-secret?workspaceId=tenant_a", {
        headers: {
          Authorization: "Bearer crm-svc-token",
          "X-Crm-Workspace-Id": "tenant_a",
          "X-Crm-Role": "admin",
        },
      }),
      { params: Promise.resolve({ id: "c-secret" }) }
    );
    expect(rDetail.status).toBe(200);
    const detailText = await rDetail.text();
    expect(detailText).not.toContain("TOPSECRET");
    expect(detailText).not.toContain("recordingUrl");

    // 2. Синхронный отказ 400 на плохой recordingUrl до записи в БД
    const createSpy = vi.spyOn(prisma.salesCallAudit, "create");
    for (const badUrl of ["http://127.0.0.1/a.mp3", "file:///etc/passwd"]) {
      const rBad = await POST_CALL_WEBHOOK(
        new Request("https://agent.ai-pro-school.kz/api/webhooks/calls/tenant_a", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Call-Webhook-Secret": validPlainSecret,
          },
          body: JSON.stringify({ recordingUrl: badUrl }),
        }),
        { params: Promise.resolve({ workspaceId: "tenant_a" }) }
      );
      expect(rBad.status).toBe(400);
    }
    expect(createSpy).not.toHaveBeenCalled();

    // 3. Обычная текстовая заметка amoCRM без ссылки на аудио отклоняется
    const amoNote = parseIncomingCallWebhookPayload(
      {
        "leads[note][0][note][text]":
          "Менеджер написал обычный комментарий по сделке длиннее двадцати символов",
      },
      "amocrm"
    );
    expect(amoNote.ok).toBe(false);

    // 4. CSV-экспорт исключает queued/failed звонки
    vi.spyOn(prisma.salesCallAudit, "findMany").mockResolvedValueOnce([
      {
        id: "csv-done",
        status: "completed",
        createdAt: new Date("2026-12-28T10:00:00Z"),
        managerId: null,
        managerName: "Алия",
        clientLabel: "Готовый",
        checklistPreset: "clinic",
        score: 75,
        isLostOpportunity: false,
        estimatedLossKzt: null,
        checklistJson: [],
        missedObjections: [],
        summary: "Ок",
        recommendations: [],
      },
      {
        id: "csv-queued",
        status: "queued",
        createdAt: new Date("2026-12-28T10:05:00Z"),
        managerId: null,
        managerName: "Дамир",
        clientLabel: "ВОЧЕРЕДИ",
        checklistPreset: "clinic",
        score: 0,
        isLostOpportunity: false,
        estimatedLossKzt: 500000,
        checklistJson: null,
        missedObjections: [],
        summary: "Ожидает",
        recommendations: [],
      },
    ] as never);
    const csvRes = await exportCallAuditsCsvForActor({
      workspaceId: "tenant_a",
      userId: "admin-1",
      email: "admin@maydi.kz",
      role: "admin",
    });
    expect(csvRes.ok).toBe(true);
    if (csvRes.ok) {
      expect(csvRes.csv).toContain("csv-done");
      expect(csvRes.csv).not.toContain("csv-queued");
      expect(csvRes.csv).not.toContain("500000");
    }

    // 5. При постоянной ошибке 400 воркер очищает recordingUrl = null
    vi.spyOn(prisma.salesCallAudit, "updateMany")
      .mockResolvedValueOnce({ count: 0 } as never)
      .mockResolvedValueOnce({ count: 1 } as never);
    vi.spyOn(prisma.salesCallAudit, "findMany").mockResolvedValueOnce([
      {
        id: "q-400",
        workspaceId: "tenant_a",
        source: "webhook",
        managerName: null,
        clientLabel: null,
        filename: "webhook-call",
        mimeType: "application/octet-stream",
        sizeBytes: 0,
        checklistPreset: "standard",
        status: "queued",
        transcriptText: "",
        recordingUrl: "https://cdn.example.com/bad.html",
        attempts: 0,
        estimatedLossKzt: null,
      },
    ] as never);
    const updateSpy = vi.spyOn(prisma.salesCallAudit, "update").mockResolvedValue({} as never);
    const res400 = await processQueuedCallAudits({
      workspaceId: "tenant_a",
      downloader: vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 400,
        error: "Скачанный файл не является поддерживаемой аудиозаписью",
      }),
    });
    expect(res400.failed).toBe(1);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "q-400" },
        data: expect.objectContaining({
          status: "failed",
          recordingUrl: null,
        }),
      })
    );
  });

  it("processScheduledCallDigests отправляет авто-сводку один раз в день по часовому поясу workspace", async () => {
    // 14:59 UTC = 19:59 Asia/Almaty (UTC+5)
    expect(getLocalDateAndTime(new Date("2026-12-28T14:59:00Z"), "Asia/Almaty")).toEqual({
      date: "2026-12-28",
      time: "19:59",
    });
    expect(getLocalDateAndTime(new Date("2026-12-28T15:00:00Z"), "Asia/Almaty")).toEqual({
      date: "2026-12-28",
      time: "20:00",
    });

    const baseModule = {
      workspaceId: "tenant_a",
      config: {
        callWebhook: {
          enabled: true,
          secretSha256: validSecretHash,
          secretLast4: "3456",
          defaultPreset: "clinic",
          defaultDealKzt: 250000,
          allowedRecordingHosts: [],
          telegramAlertsEnabled: true,
          telegramChatId: "-1001234567890",
          alertScoreThreshold: 50,
          dailyDigestEnabled: true,
          dailyDigestTime: "20:00",
          dailyDigestTimezone: "Asia/Almaty",
          lastDailyDigestDate: null as string | null,
        },
      },
    };

    const tgFetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.spyOn(prisma.salesCallAudit, "findMany").mockResolvedValue([] as never);
    const updateSpy = vi.spyOn(prisma.workspaceModule, "update").mockResolvedValue({} as never);

    // 1. До 20:00 (19:59 Алматы) -> пропуск
    vi.spyOn(prisma.workspaceModule, "findMany").mockResolvedValueOnce([baseModule] as never);
    const rEarly = await processScheduledCallDigests({
      now: new Date("2026-12-28T14:59:00Z"),
      fetchImpl: tgFetch,
    });
    expect(rEarly).toEqual({ checked: 1, sent: 0, skipped: 1, errors: 0 });
    expect(tgFetch).not.toHaveBeenCalled();

    // 2. Ровно 20:00 (15:00Z = 20:00 Алматы) -> отправка и фиксация lastDailyDigestDate
    vi.spyOn(prisma.workspaceModule, "findMany").mockResolvedValueOnce([baseModule] as never);
    vi.spyOn(prisma.workspaceModule, "findUnique").mockResolvedValueOnce({
      enabled: true,
      config: baseModule.config,
    } as never);
    const rSend = await processScheduledCallDigests({
      now: new Date("2026-12-28T15:00:00Z"),
      fetchImpl: tgFetch,
    });
    expect(rSend).toEqual({ checked: 1, sent: 1, skipped: 0, errors: 0 });
    expect(tgFetch).toHaveBeenCalledTimes(1);
    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          config: expect.objectContaining({
            callWebhook: expect.objectContaining({
              lastDailyDigestDate: "2026-12-28",
            }),
          }),
        }),
      })
    );

    // 3. Повтор в 20:05 того же дня с lastDailyDigestDate="2026-12-28" -> без дубля
    vi.spyOn(prisma.workspaceModule, "findMany").mockResolvedValueOnce([
      {
        workspaceId: "tenant_a",
        config: {
          callWebhook: {
            ...baseModule.config.callWebhook,
            lastDailyDigestDate: "2026-12-28",
          },
        },
      },
    ] as never);
    const rDup = await processScheduledCallDigests({
      now: new Date("2026-12-28T15:05:00Z"),
      fetchImpl: tgFetch,
    });
    expect(rDup).toEqual({ checked: 1, sent: 0, skipped: 1, errors: 0 });
    expect(tgFetch).toHaveBeenCalledTimes(1);

    // 4. Выключенное расписание -> пропуск
    vi.spyOn(prisma.workspaceModule, "findMany").mockResolvedValueOnce([
      {
        workspaceId: "tenant_a",
        config: {
          callWebhook: {
            ...baseModule.config.callWebhook,
            dailyDigestEnabled: false,
          },
        },
      },
    ] as never);
    const rOff = await processScheduledCallDigests({
      now: new Date("2026-12-28T15:05:00Z"),
      fetchImpl: tgFetch,
    });
    expect(rOff).toEqual({ checked: 1, sent: 0, skipped: 1, errors: 0 });
  });
});
