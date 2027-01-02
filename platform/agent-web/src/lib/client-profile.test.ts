import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { store, txMock, mockPrisma } = vi.hoisted(() => {
  const map = new Map<
    string,
    {
      workspaceId: string;
      moduleKey: string;
      enabled: boolean;
      config: unknown;
      updatedAt: Date;
    }
  >();
  const key = (workspaceId: string, moduleKey: string) =>
    `${workspaceId}::${moduleKey}`;

  const client: {
    $transaction: ReturnType<typeof vi.fn>;
    workspaceModule: {
      findUnique: ReturnType<typeof vi.fn>;
      findMany: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
    };
  } = {
    $transaction: vi.fn(),
    workspaceModule: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { workspaceId_moduleKey: { workspaceId: string; moduleKey: string } };
        }) => {
          const k = key(
            where.workspaceId_moduleKey.workspaceId,
            where.workspaceId_moduleKey.moduleKey
          );
          return map.get(k) ?? null;
        }
      ),
      findMany: vi.fn(
        async ({
          where,
        }: {
          where?: { workspaceId?: string; moduleKey?: string; enabled?: boolean };
        }) => {
          const list = Array.from(map.values());
          return list.filter((row) => {
            if (where?.workspaceId && row.workspaceId !== where.workspaceId) return false;
            if (where?.moduleKey && row.moduleKey !== where.moduleKey) return false;
            if (typeof where?.enabled === "boolean" && row.enabled !== where.enabled) {
              return false;
            }
            return true;
          });
        }
      ),
      upsert: vi.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { workspaceId_moduleKey: { workspaceId: string; moduleKey: string } };
          create: { workspaceId: string; moduleKey: string; enabled: boolean; config?: unknown };
          update: { enabled?: boolean; config?: unknown };
        }) => {
          const k = key(
            where.workspaceId_moduleKey.workspaceId,
            where.workspaceId_moduleKey.moduleKey
          );
          const prev = map.get(k);
          const row = {
            workspaceId: prev?.workspaceId ?? create.workspaceId,
            moduleKey: prev?.moduleKey ?? create.moduleKey,
            enabled: prev ? (update.enabled ?? prev.enabled) : create.enabled,
            config: prev
              ? update.config !== undefined
                ? update.config
                : prev.config
              : (create.config ?? null),
            updatedAt: new Date("2026-12-30T13:00:00.000Z"),
          };
          map.set(k, row);
          return row;
        }
      ),
    },
  };

  const tx = vi.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(client));
  client.$transaction = tx;
  return { store: map, txMock: tx, mockPrisma: client };
});

function keyOf(workspaceId: string, moduleKey: string) {
  return `${workspaceId}::${moduleKey}`;
}

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  applyClientProfileModules,
  checkPublicClientProfileRateLimit,
  createClientProfileInvite,
  getAdminClientProfile,
  getPublicClientProfileByToken,
  resetPublicClientProfileRateLimitForTests,
  revokeClientProfileInvite,
  saveAdminClientProfile,
  submitPublicClientProfileByToken,
  validateClientProfileInput,
  verifyAdminSameOrigin,
} from "@/lib/client-profile";
import {
  buildClientEnvTemplate,
  buildCoolTrafficProjectYaml,
  buildServiceContractPayload,
} from "@/lib/client-profile-export";
import { resolveClientIntegrations } from "@/lib/client-profile-integrations";
import {
  CLIENT_PROFILE_MODULE_KEY,
  listKnownWorkspaces,
  listWorkspaceModulesWithEffectiveState,
} from "@/lib/workspace-modules";
import { PUT as putWorkspaceModule } from "@/app/api/admin/workspace-modules/route";
import { GET as getInternalProfile } from "@/app/api/internal/client-profile/route";

describe("client-profile", () => {
  beforeEach(() => {
    store.clear();
    txMock.mockClear();
    resetPublicClientProfileRateLimitForTests();
    vi.unstubAllEnvs();
  });

  it("валидирует Meta ID (снимает act_), домены и отклоняет опасные URL", () => {
    const ok = validateClientProfileInput(
      {
        company: {
          brandName: "Cool Traffic",
          currency: "kzt",
          timezone: "Asia/Almaty",
          websiteUrl: "https://cooltraffic.kz",
          contactEmail: "owner@cooltraffic.kz",
        },
        domains: {
          primaryDomain: "https://CoolTraffic.KZ/",
          adsDomain: "traffic.maydi.net",
        },
        products: ["ads_control", "sales_crm", "ads_control"],
        meta: {
          businessId: "291309207393384",
          adAccountId: "act_3571933976357282",
          datasetId: "1280093895958146",
        },
        channels: {
          crmType: "amocrm",
          amocrmDomain: "cool.amocrm.ru",
        },
      },
      { mode: "admin" }
    );
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.data.meta.adAccountId).toBe("3571933976357282");
    expect(ok.data.company.currency).toBe("KZT");
    expect(ok.data.domains.primaryDomain).toBe("cooltraffic.kz");
    expect(ok.data.products).toEqual(["ads_control", "sales_crm"]);

    const badJs = validateClientProfileInput(
      { company: { websiteUrl: "javascript:alert(1)" } },
      { mode: "admin" }
    );
    expect(badJs.ok).toBe(false);

    const badDomain = validateClientProfileInput(
      { domains: { primaryDomain: "not a domain!!" } },
      { mode: "public" }
    );
    expect(badDomain.ok).toBe(false);

    const badCurrency = validateClientProfileInput(
      { company: { currency: "EUR" } },
      { mode: "admin" }
    );
    expect(badCurrency.ok).toBe(false);

    const badCrm = validateClientProfileInput(
      { channels: { crmType: "salesforce" } },
      { mode: "admin" }
    );
    expect(badCrm.ok).toBe(false);

    const badProduct = validateClientProfileInput(
      { products: ["unknown_product"] },
      { mode: "admin" }
    );
    expect(badProduct.ok).toBe(false);
  });

  it("скрывает adminNotes, secretsChecklist и _invite от клиента и не затирает их при отправке анкеты", async () => {
    const saved = await saveAdminClientProfile({
      workspaceId: "cool_traffic",
      actor: "admin@maydi.net",
      input: {
        company: { brandName: "Cool Traffic", currency: "USD" },
        products: ["ads_control"],
        notes: { clientNotes: "Старый коммент", adminNotes: "Внутренняя тайна" },
        secretsChecklist: { metaAccessToken: true, metaAppSecret: true },
      },
    });
    expect(saved.ok).toBe(true);

    const inv = await createClientProfileInvite({
      workspaceId: "cool_traffic",
      actor: "admin@maydi.net",
    });
    expect(inv.ok).toBe(true);
    if (!inv.ok) return;

    const pub = await getPublicClientProfileByToken(inv.rawToken);
    expect(pub.ok).toBe(true);
    if (!pub.ok) return;
    const serialized = JSON.stringify(pub.data);
    expect(serialized).not.toContain("Внутренняя тайна");
    expect(serialized).not.toContain("secretsChecklist");
    expect(serialized).not.toContain("tokenHash");

    const updated = await submitPublicClientProfileByToken(inv.rawToken, {
      company: { brandName: "Cool Traffic KZ", currency: "KZT" },
      products: ["ads_control", "autopost"],
      notes: { clientNotes: "Заполнили", adminNotes: "ВЗЛОМ" },
      secretsChecklist: { metaAccessToken: false },
    });
    expect(updated.ok).toBe(true);

    const adminAfter = await getAdminClientProfile("cool_traffic");
    expect(adminAfter.profile.company.brandName).toBe("Cool Traffic KZ");
    expect(adminAfter.profile.notes.clientNotes).toBe("Заполнили");
    expect(adminAfter.profile.notes.adminNotes).toBe("Внутренняя тайна");
    expect(adminAfter.profile.secretsChecklist.metaAccessToken).toBe(true);
    expect(adminAfter.profile.secretsChecklist.metaAppSecret).toBe(true);
    expect(adminAfter.inviteSummary.submissionsCount).toBe(1);

    const revoked = await revokeClientProfileInvite({ workspaceId: "cool_traffic" });
    expect(revoked.ok).toBe(true);
    const afterRevoke = await getPublicClientProfileByToken(inv.rawToken);
    expect(afterRevoke.ok).toBe(false);
    if (!afterRevoke.ok) expect(afterRevoke.status).toBe(410);
  });

  it("безопасно экранирует YAML, не кладёт секреты в .env и синхронизирует управляемые модули", async () => {
    const validated = validateClientProfileInput(
      {
        company: {
          brandName: 'Brand "X": injected\n  evil: true',
          currency: "KZT",
          timezone: "Asia/Almaty",
        },
        products: ["ads_control", "ai_reputation"],
        meta: { adAccountId: "3571933976357282", datasetId: "1280093895958146" },
        channels: { crmType: "maydi", wazzupEnabled: true },
        notes: { clientNotes: "ok", adminNotes: "secret-note" },
        secretsChecklist: { metaAccessToken: true },
      },
      { mode: "admin" }
    );
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const yaml = buildCoolTrafficProjectYaml("demo_ws", validated.data);
    expect(yaml).toContain('name: "Brand \\"X\\": injected   evil: true"');
    expect(yaml).not.toContain("\n  evil: true");

    const env = buildClientEnvTemplate("demo_ws", validated.data);
    expect(env).toContain("META_ACCESS_TOKEN=");
    expect(env).not.toContain("META_ACCESS_TOKEN=<");
    expect(env).toContain("# Профили Docker: core,ads");
    expect(env).toContain("CLIENT_MODULES=ads_control,ai_reputation,capi_analytics,capi_sync,cool_traffic_bridge");
    expect(env).not.toContain("\nevil: true");

    const contract = buildServiceContractPayload("demo_ws", validated.data, null);
    expect(JSON.stringify(contract)).not.toContain("secret-note");
    expect(JSON.stringify(contract)).not.toContain("secretsChecklist");

    await saveAdminClientProfile({ workspaceId: "demo_ws", input: validated.data });
    const applied = await applyClientProfileModules({ workspaceId: "demo_ws" });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const byKey = new Map(applied.applied.map((m) => [m.moduleKey, m.enabled]));
    expect(byKey.get("ads_control")).toBe(true);
    expect(byKey.get("capi_sync")).toBe(true);
    expect(byKey.get("ai_reputation")).toBe(true);
    expect(byKey.get("ai_voice_sales")).toBe(false);
  });

  it("скрывает client_profile из /superadmin/workspaces и блокирует прямую перезапись", async () => {
    vi.stubEnv("PLATFORM_ADMIN_API_KEY", "test-platform-key-12345");
    await saveAdminClientProfile({
      workspaceId: "hidden_ws",
      input: { company: { brandName: "Hidden Co" } },
    });

    const mods = await listWorkspaceModulesWithEffectiveState("hidden_ws");
    expect(mods.some((m) => m.moduleKey === CLIENT_PROFILE_MODULE_KEY)).toBe(false);

    const workspaces = await listKnownWorkspaces();
    const row = workspaces.find((w) => w.workspaceId === "hidden_ws");
    expect(row?.overrideCount).toBe(0);

    const req = new Request("http://localhost:3000/api/admin/workspace-modules", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Platform-Admin-Key": "test-platform-key-12345",
      },
      body: JSON.stringify({
        workspaceId: "hidden_ws",
        moduleKey: CLIENT_PROFILE_MODULE_KEY,
        enabled: true,
        config: {},
      }),
    });
    const res = await putWorkspaceModule(req);
    expect(res.status).toBe(400);
  });

  it("ограничивает частоту запросов публичной анкеты (rate limit)", () => {
    for (let i = 0; i < 20; i++) {
      expect(checkPublicClientProfileRateLimit("1.2.3.4:tok", 1000).allowed).toBe(true);
    }
    const blocked = checkPublicClientProfileRateLimit("1.2.3.4:tok", 1001);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
  });

  it("проверяет same-origin строго по authActor и отклоняет Origin: null и поддельный Bearer", () => {
    const okSame = new Request("https://maydi.net/api/admin/client-profile", {
      method: "POST",
      headers: { host: "maydi.net", origin: "https://maydi.net" },
    });
    expect(verifyAdminSameOrigin(okSame, "admin@maydi.net").ok).toBe(true);

    const badCross = new Request("https://maydi.net/api/admin/client-profile", {
      method: "POST",
      headers: { host: "maydi.net", origin: "https://evil.example" },
    });
    expect(verifyAdminSameOrigin(badCross, "admin@maydi.net").ok).toBe(false);

    const badNullOrigin = new Request("https://maydi.net/api/admin/client-profile", {
      method: "POST",
      headers: { host: "maydi.net", origin: "null" },
    });
    expect(verifyAdminSameOrigin(badNullOrigin, "admin@maydi.net").ok).toBe(false);

    const fakeBearer = new Request("https://maydi.net/api/admin/client-profile", {
      method: "POST",
      headers: {
        host: "maydi.net",
        origin: "https://evil.example",
        authorization: "Bearer fake-token",
      },
    });
    expect(verifyAdminSameOrigin(fakeBearer, "admin@maydi.net").ok).toBe(false);

    const okApiKey = new Request("https://maydi.net/api/admin/client-profile", {
      method: "POST",
      headers: {
        host: "maydi.net",
        origin: "https://evil.example",
        "x-platform-admin-key": "secret-key",
      },
    });
    expect(verifyAdminSameOrigin(okApiKey, "platform-api-key").ok).toBe(true);
  });

  it("валидирует telegramAlertChatId, защищает от пустого products, предзаполняет модули и восстанавливает поля из JSONB", async () => {
    const badTg = validateClientProfileInput(
      { channels: { telegramAlertChatId: "-100123 # comment" } },
      { mode: "admin" }
    );
    expect(badTg.ok).toBe(false);

    const goodTg = validateClientProfileInput(
      { channels: { telegramAlertChatId: "-1001234567890" } },
      { mode: "admin" }
    );
    expect(goodTg.ok).toBe(true);

    // Предзаполнение products из реально включённых модулей при отсутствии client_profile
    store.set(keyOf("legacy_ws", "capi_sync"), {
      workspaceId: "legacy_ws",
      moduleKey: "capi_sync",
      enabled: true,
      config: null,
      updatedAt: new Date("2026-12-30T12:00:00.000Z"),
    });
    store.set(keyOf("legacy_ws", "ai_reputation"), {
      workspaceId: "legacy_ws",
      moduleKey: "ai_reputation",
      enabled: true,
      config: null,
      updatedAt: new Date("2026-12-30T12:00:00.000Z"),
    });
    const inferred = await getAdminClientProfile("legacy_ws");
    expect(inferred.exists).toBe(false);
    expect(inferred.profile.products).toContain("ads_control");
    expect(inferred.profile.products).toContain("ai_reputation");

    // Запрет случайно выключить все модули при пустом products
    await saveAdminClientProfile({
      workspaceId: "empty_ws",
      input: { company: { brandName: "Empty Co" }, products: [] },
    });
    expect(txMock).toHaveBeenCalledTimes(1);
    const blockedApply = await applyClientProfileModules({ workspaceId: "empty_ws" });
    expect(blockedApply.ok).toBe(false);
    if (!blockedApply.ok) expect(blockedApply.status).toBe(400);

    // Битое одно поле в JSONB не должно сбрасывать остальные поля
    store.set(keyOf("partial_ws", CLIENT_PROFILE_MODULE_KEY), {
      workspaceId: "partial_ws",
      moduleKey: CLIENT_PROFILE_MODULE_KEY,
      enabled: true,
      config: {
        schemaVersion: 1,
        profile: {
          company: { brandName: "Живой бренд", websiteUrl: "javascript:bad" },
          meta: { datasetId: "1280093895958146" },
        },
      },
      updatedAt: new Date("2026-12-30T12:00:00.000Z"),
    });
    const recovered = await getAdminClientProfile("partial_ws");
    expect(recovered.profile.company.brandName).toBe("Живой бренд");
    expect(recovered.profile.meta.datasetId).toBe("1280093895958146");
    expect(recovered.profile.company.websiteUrl).toBe("");
  });

  it("внутренний API работает по fail-closed схеме и не раскрывает приватные поля", async () => {
    await saveAdminClientProfile({
      workspaceId: "svc_ws",
      input: {
        company: { brandName: "Svc Brand" },
        notes: { adminNotes: "private-only" },
      },
    });

    const noKeyRes = await getInternalProfile(
      new Request("http://localhost:3000/api/internal/client-profile?workspaceId=svc_ws")
    );
    expect(noKeyRes.status).toBe(403);

    vi.stubEnv("INTERNAL_API_KEY", "internal-secret-999");

    const badKeyRes = await getInternalProfile(
      new Request("http://localhost:3000/api/internal/client-profile?workspaceId=svc_ws", {
        headers: { "X-API-Key": "wrong" },
      })
    );
    expect(badKeyRes.status).toBe(403);

    const okRes = await getInternalProfile(
      new Request("http://localhost:3000/api/internal/client-profile?workspaceId=svc_ws", {
        headers: { "X-API-Key": "internal-secret-999" },
      })
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("no-store");
    expect(okRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const json = (await okRes.json()) as { ok: boolean; profile: { company: { brandName: string } } };
    expect(json.ok).toBe(true);
    expect(json.profile.company.brandName).toBe("Svc Brand");
    expect(JSON.stringify(json)).not.toContain("private-only");
  });

  it("генерирует client.env, который напрямую проходит resolve-profiles.sh установщика", () => {
    const resolveScript = path.resolve(
      process.cwd(),
      "..",
      "deploy",
      "client",
      "scripts",
      "resolve-profiles.sh"
    );
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-env-test-"));

    const resolveEnv = (envContent: string) => {
      const envFile = path.join(tmpDir, "client.env");
      fs.writeFileSync(envFile, envContent, "utf8");
      const out = execFileSync(
        "bash",
        [resolveScript, "--env-file", envFile, "--format", "env"],
        { encoding: "utf8" }
      );
      return Object.fromEntries(
        out
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf("=");
            return [line.slice(0, idx), line.slice(idx + 1)];
          })
      );
    };

    try {
      // 1. Реклама + AI-репутация (+ защита от env-инъекции в buildClientEnvTemplate)
      const adsRep = validateClientProfileInput(
        {
          company: { brandName: "MayDi Co", contactEmail: "ops@maydi.kz" },
          domains: { primaryDomain: "panel.maydi.kz" },
          products: ["ads_control", "ai_reputation"],
          channels: { telegramAlertChatId: "-1001234567890" },
        },
        { mode: "admin" }
      );
      expect(adsRep.ok).toBe(true);
      if (!adsRep.ok) return;
      const yaml = buildCoolTrafficProjectYaml("maydi_ws", adsRep.data);
      expect(yaml).toContain('telegram_chat_id: "-1001234567890"');
      const dirtyProfile = {
        ...adsRep.data,
        company: { ...adsRep.data.company, brandName: "MayDi\nINJECT=1" },
        domains: { ...adsRep.data.domains, primaryDomain: "https://panel.maydi.kz/crm" },
      };
      const env1 = buildClientEnvTemplate("maydi_ws", dirtyProfile);
      expect(env1).not.toContain("\nINJECT=1");
      expect(env1).toContain("CLIENT_DOMAIN=panel.maydi.kz");
      expect(env1).toContain("POSTGRES_PASSWORD=\n");
      const r1 = resolveEnv(env1);
      expect(r1.COMPOSE_PROFILES).toBe("core,ads");
      expect(r1.EFFECTIVE_PRODUCTS).toBe("ads,analytics,reputation");

      // 2. Один сервис: AI-аудит продаж (без sales-agent)
      const auditOnly = validateClientProfileInput(
        {
          company: { brandName: "Audit Co" },
          domains: { primaryDomain: "audit.client.kz" },
          products: ["sales_audit"],
        },
        { mode: "admin" }
      );
      expect(auditOnly.ok).toBe(true);
      if (!auditOnly.ok) return;
      const r2 = resolveEnv(buildClientEnvTemplate("audit_ws", auditOnly.data));
      expect(r2.COMPOSE_PROFILES).toBe("core");
      expect(r2.EFFECTIVE_PRODUCTS).toBe("sales");
      expect(r2.EFFECTIVE_MODULES).toBe("sales_ai_audit");

      // 3. Только автопостинг (без core)
      const postOnly = validateClientProfileInput(
        {
          company: { brandName: "Post Co" },
          domains: { autopostDomain: "post.client.kz" },
          products: ["autopost"],
        },
        { mode: "admin" }
      );
      expect(postOnly.ok).toBe(true);
      if (!postOnly.ok) return;
      const r3 = resolveEnv(buildClientEnvTemplate("post_ws", postOnly.data));
      expect(r3.COMPOSE_PROFILES).toBe("autopost");
      expect(r3.EFFECTIVE_PRODUCTS).toBe("");
      expect(r3.AUTOPOST_PUBLIC_URL).toBe("https://post.client.kz");

      // 4. Отдел продаж + автопостинг
      const salesPost = validateClientProfileInput(
        {
          company: { brandName: "Sales Co" },
          domains: { salesDomain: "sales.client.kz", autopostDomain: "post.client.kz" },
          products: ["sales_crm", "autopost"],
        },
        { mode: "admin" }
      );
      expect(salesPost.ok).toBe(true);
      if (!salesPost.ok) return;
      const r4 = resolveEnv(buildClientEnvTemplate("sp_ws", salesPost.data));
      expect(r4.COMPOSE_PROFILES).toBe("core,sales-agent,autopost");
      expect(r4.EFFECTIVE_PRODUCTS).toBe("sales");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolveClientIntegrations определяет статусы для default без утечки секретов", async () => {
    store.set(keyOf("default", "cool_traffic_bridge"), {
      workspaceId: "default",
      moduleKey: "cool_traffic_bridge",
      enabled: true,
      config: null,
      updatedAt: new Date(),
    });
    store.set(keyOf("default", "capi_sync"), {
      workspaceId: "default",
      moduleKey: "capi_sync",
      enabled: true,
      config: null,
      updatedAt: new Date(),
    });
    store.set(keyOf("default", "google_calendar_sync"), {
      workspaceId: "default",
      moduleKey: "google_calendar_sync",
      enabled: true,
      config: { calendarId: "donttouchegoista@gmail.com" },
      updatedAt: new Date(),
    });

    const secretMarker = "SUPER_SECRET_TEST_TOKEN_DO_NOT_LEAK_999";
    vi.stubEnv("AMO_LONG_LIVED_TOKEN", secretMarker);
    vi.stubEnv("AMOCRM_WEBHOOK_SECRET", secretMarker);
    vi.stubEnv("COOL_TRAFFIC_API_KEY", secretMarker);
    vi.stubEnv("ADMIN_BOT_TOKEN", secretMarker);
    vi.stubEnv("AUTOPOST_PUBLIC_URL", "https://post.maydi.net");
    vi.stubEnv("AMO_ENABLED", "false");
    vi.stubEnv("BITRIX24_ENABLED", "false");

    const parsed = validateClientProfileInput(
      {
        company: { brandName: "MayDi" },
        domains: { primaryDomain: "maydi.net", autopostDomain: "post.maydi.net" },
        products: ["ads_control", "autopost"],
        meta: {
          adAccountId: "3571933976357282",
          datasetId: "1280093895958146",
          pixelId: "1280093895958146",
          wabaId: "1087814867656654",
          facebookPageUrl: "https://www.facebook.com/profile.php?id=61597916747327",
        },
        channels: {
          telegramChannel: "@maydi_studio",
          googleCalendarId: "donttouchegoista@gmail.com",
          crmType: "maydi",
        },
        secretsChecklist: {
          metaAccessToken: true,
          telegramBotToken: true,
        },
      },
      { mode: "admin", fallbackWorkspaceId: "default" }
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const list = await resolveClientIntegrations("default", parsed.data);
    const byId = new Map(list.map((i) => [i.id, i]));

    expect(byId.get("meta-ads")?.state).toBe("connected");
    expect(byId.get("google-calendar")?.state).toBe("connected");
    expect(byId.get("autopost")?.state).toBe("connected");
    expect(byId.get("facebook")?.state).toBe("connected");
    expect(byId.get("telegram")?.state).toBe("connected");
    expect(byId.get("whatsapp")?.state).toBe("partial");
    expect(byId.get("amocrm")?.state).toBe("disconnected");
    expect(byId.get("bitrix24")?.state).toBe("disconnected");

    // Порядок: сначала connected, затем partial, затем disconnected
    const ranks = list.map((i) =>
      i.state === "connected" ? 0 : i.state === "partial" ? 1 : 2
    );
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

    // Значения секретов нигде не утекают в ответ
    expect(JSON.stringify(list)).not.toContain(secretMarker);
  });

  it("resolveClientIntegrations не пропускает env основного сервера в чужой workspace", async () => {
    vi.stubEnv("AMO_ENABLED", "true");
    vi.stubEnv("AMO_LONG_LIVED_TOKEN", "main-server-amo-token");
    vi.stubEnv("COOL_TRAFFIC_URL", "http://cool-traffic-mvp:8080");
    vi.stubEnv("COOL_TRAFFIC_API_KEY", "main-server-ct-key");
    vi.stubEnv("ADMIN_BOT_TOKEN", "main-server-bot-token");
    vi.stubEnv("AUTOPOST_PUBLIC_URL", "https://post.maydi.net");

    const emptyParsed = validateClientProfileInput(
      { company: { brandName: "Cool Traffic" } },
      { mode: "admin", fallbackWorkspaceId: "cool_traffic" }
    );
    expect(emptyParsed.ok).toBe(true);
    if (!emptyParsed.ok) return;

    const before = await resolveClientIntegrations("cool_traffic", emptyParsed.data);
    expect(before.every((i) => i.state === "disconnected")).toBe(true);

    // Включаем amocrm_sync и задаём домен для cool_traffic
    store.set(keyOf("cool_traffic", "amocrm_sync"), {
      workspaceId: "cool_traffic",
      moduleKey: "amocrm_sync",
      enabled: true,
      config: null,
      updatedAt: new Date(),
    });
    const amoParsed = validateClientProfileInput(
      {
        company: { brandName: "Cool Traffic" },
        channels: { crmType: "amocrm", amocrmDomain: "cooltraffic.amocrm.ru" },
      },
      { mode: "admin", fallbackWorkspaceId: "cool_traffic" }
    );
    expect(amoParsed.ok).toBe(true);
    if (!amoParsed.ok) return;

    const after = await resolveClientIntegrations("cool_traffic", amoParsed.data);
    const amo = after.find((i) => i.id === "amocrm");
    expect(amo?.state).toBe("connected");
    expect(amo?.detail).toContain("cooltraffic.amocrm.ru");
    expect(after.find((i) => i.id === "meta-ads")?.state).toBe("disconnected");
    expect(after.find((i) => i.id === "autopost")?.state).toBe("disconnected");
  });

  it("listKnownWorkspaces возвращает brandName из client_profile", async () => {
    const saved = await saveAdminClientProfile({
      workspaceId: "default",
      input: { company: { brandName: "MayDi" } },
      actor: "test",
    });
    expect(saved.ok).toBe(true);

    const list = await listKnownWorkspaces();
    const def = list.find((w) => w.workspaceId === "default");
    expect(def?.brandName).toBe("MayDi");
  });
});
