import { NextResponse } from "next/server";
import { authorizePlatformAdminFromRequest } from "@/lib/platform-admin-auth";
import {
  DEFAULT_WORKSPACE_ID,
  INTERNAL_WORKSPACE_STORAGE_KEYS,
  KNOWN_WORKSPACE_MODULES,
  listKnownWorkspaces,
  listWorkspaceModulesWithEffectiveState,
  normalizeModuleKey,
  normalizeWorkspaceId,
  setWorkspaceModuleEnabled,
} from "@/lib/workspace-modules";

export async function GET(request: Request) {
  const auth = authorizePlatformAdminFromRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const url = new URL(request.url);
  if (url.searchParams.get("listWorkspaces") === "1") {
    const workspaces = await listKnownWorkspaces();
    return NextResponse.json({ workspaces });
  }

  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(
      url.searchParams.get("workspaceId") || DEFAULT_WORKSPACE_ID
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
      { status: 400 }
    );
  }

  const modules = await listWorkspaceModulesWithEffectiveState(workspaceId);
  return NextResponse.json({
    workspaceId,
    knownModules: KNOWN_WORKSPACE_MODULES,
    modules,
  });
}

export async function PUT(request: Request) {
  const auth = authorizePlatformAdminFromRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
  }

  const record = body as Record<string, unknown>;
  if (typeof record.enabled !== "boolean") {
    return NextResponse.json(
      { error: "Поле enabled (boolean) обязательно" },
      { status: 400 }
    );
  }

  let workspaceId: string;
  let moduleKey: string;
  try {
    workspaceId = normalizeWorkspaceId(
      typeof record.workspaceId === "string" ? record.workspaceId : DEFAULT_WORKSPACE_ID
    );
    moduleKey = normalizeModuleKey(
      typeof record.moduleKey === "string" ? record.moduleKey : ""
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Некорректные параметры" },
      { status: 400 }
    );
  }

  if (INTERNAL_WORKSPACE_STORAGE_KEYS.has(moduleKey)) {
    return NextResponse.json(
      { error: "Служебное хранилище нельзя редактировать вручную" },
      { status: 400 }
    );
  }

  const config =
    record.config && typeof record.config === "object" && !Array.isArray(record.config)
      ? (record.config as Record<string, unknown>)
      : record.config === null
        ? null
        : undefined;

  if (config && JSON.stringify(config).length > 16_384) {
    return NextResponse.json(
      { error: "JSON config слишком большой (макс. 16 КБ)" },
      { status: 400 }
    );
  }

  const updated = await setWorkspaceModuleEnabled({
    workspaceId,
    moduleKey,
    enabled: record.enabled,
    config,
    actor: auth.actor,
  });

  return NextResponse.json({ ok: true, module: updated });
}
