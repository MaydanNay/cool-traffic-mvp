#!/usr/bin/env node
/**
 * Первичная настройка и обновление клиентской БД:
 * 1) применяет миграции Prisma (только при CLIENT_BOOTSTRAP_ALLOW_MIGRATE=1);
 * 2) синхронизирует включённые/выключенные модули в WorkspaceModule для workspace "default",
 *    не затирая пользовательские JSON-конфиги существующих модулей.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import pg from "pg";

if (process.env.CLIENT_BOOTSTRAP_ALLOW_MIGRATE !== "1") {
  console.error(
    "[bootstrap] Отказ: для применения миграций на БД клиента задайте CLIENT_BOOTSTRAP_ALLOW_MIGRATE=1."
  );
  process.exit(1);
}

const databaseUrl = (process.env.DATABASE_URL || "").trim();
if (!databaseUrl) {
  console.error("[bootstrap] Не задан DATABASE_URL.");
  process.exit(1);
}

const MANAGED_MODULES = [
  "crm_core",
  "ai_consultant",
  "sales_ai_audit",
  "ai_voice_sales",
  "team_management",
  "telegram_task_tracker",
  "google_calendar_sync",
  "ads_control",
  "cool_traffic_bridge",
  "capi_analytics",
  "capi_sync",
  "ai_reputation",
];

const EXTRA_ALLOWED_MODULES = new Set([
  ...MANAGED_MODULES,
  "whatsapp_ai",
  "instagram_ai",
  "instagram_comments",
  "amocrm_sync",
  "bitrix24_sync",
  "web_lead_webhook",
  "lead_capture",
]);

const PRODUCT_DEFAULT_MODULES = {
  sales: ["crm_core", "ai_consultant", "sales_ai_audit"],
  team: ["team_management", "telegram_task_tracker", "google_calendar_sync"],
  ads: ["ads_control", "cool_traffic_bridge"],
  analytics: ["capi_analytics", "capi_sync"],
  reputation: ["ai_reputation"],
};

function splitCsv(raw) {
  return (raw || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function resolveEnabledModules() {
  const explicitModules = splitCsv(process.env.EFFECTIVE_MODULES || process.env.CLIENT_MODULES);
  if (explicitModules.length > 0) {
    return new Set(explicitModules.filter((k) => EXTRA_ALLOWED_MODULES.has(k)));
  }
  const products = splitCsv(process.env.EFFECTIVE_PRODUCTS || process.env.CLIENT_PRODUCTS);
  if (products.length > 0) {
    const out = new Set();
    for (const p of products) {
      for (const m of PRODUCT_DEFAULT_MODULES[p] || []) {
        out.add(m);
      }
    }
    return out;
  }
  return null;
}

const WORKSPACE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const projectIdRaw = (process.env.COOL_TRAFFIC_PROJECT_ID || "").trim();
const workspaceIds = ["default"];
if (projectIdRaw && projectIdRaw !== "default" && WORKSPACE_ID_RE.test(projectIdRaw)) {
  workspaceIds.push(projectIdRaw);
}

const rootDir = path.resolve(process.cwd(), "..");
const prismaBin = path.join(rootDir, "node_modules", ".bin", "prisma");

console.info("[bootstrap] Применяю миграции Prisma...");
execFileSync(prismaBin, ["migrate", "deploy"], {
  cwd: rootDir,
  stdio: "inherit",
  env: process.env,
});

const enabledModules = resolveEnabledModules();
if (enabledModules === null) {
  console.info("[bootstrap] Состав модулей не указан, синхронизация WorkspaceModule пропущена.");
  process.exit(0);
}

const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
const client = await pool.connect();

try {
  await client.query("BEGIN");
  const allKeys = Array.from(new Set([...MANAGED_MODULES, ...enabledModules]));
  for (const workspaceId of workspaceIds) {
    for (const moduleKey of allKeys) {
      const enabled = enabledModules.has(moduleKey);
      await client.query(
        `INSERT INTO "WorkspaceModule" ("id", "workspaceId", "moduleKey", "enabled", "createdAt", "updatedAt")
         VALUES (gen_random_uuid()::text, $1, $2, $3, NOW(), NOW())
         ON CONFLICT ("workspaceId", "moduleKey")
         DO UPDATE SET "enabled" = EXCLUDED."enabled", "updatedAt" = NOW()`,
        [workspaceId, moduleKey, enabled]
      );
    }
  }
  await client.query("COMMIT");
  console.info(
    `[bootstrap] Модули для workspace="${workspaceIds.join(", ")}" синхронизированы. Включено: ${
      Array.from(enabledModules).sort().join(", ") || "нет"
    }.`
  );
} catch (error) {
  await client.query("ROLLBACK");
  console.error("[bootstrap] Ошибка синхронизации модулей:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
