import { NextResponse } from "next/server";
import {
  applyClientProfileModules,
  createClientProfileInvite,
  getAdminClientProfile,
  revokeClientProfileInvite,
  saveAdminClientProfile,
  verifyAdminSameOrigin,
} from "@/lib/client-profile";
import { buildClientProfileExports } from "@/lib/client-profile-export";
import { resolveClientIntegrations } from "@/lib/client-profile-integrations";
import { resolveRequestOrigin } from "@/lib/og-metadata";
import { authorizePlatformAdminFromRequest } from "@/lib/platform-admin-auth";
import {
  DEFAULT_WORKSPACE_ID,
  listKnownWorkspaces,
  normalizeWorkspaceId,
} from "@/lib/workspace-modules";

const MAX_PROFILE_JSON_BYTES = 32 * 1024;
const MAX_ACTION_JSON_BYTES = 8 * 1024;
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

async function readJsonBody(
  request: Request,
  maxBytes: number
): Promise<
  { ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }
> {
  const raw = await request.text().catch(() => "");
  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    return { ok: false, status: 413, error: "Слишком большой размер запроса" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, error: "Некорректный JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "Ожидается JSON-объект" };
  }
  return { ok: true, data: parsed as Record<string, unknown> };
}

export async function GET(request: Request) {
  const auth = authorizePlatformAdminFromRequest(request);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }

  const url = new URL(request.url);
  if (url.searchParams.get("listWorkspaces") === "1") {
    const workspaces = await listKnownWorkspaces();
    return jsonResponse({ ok: true, workspaces });
  }

  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(
      url.searchParams.get("workspaceId") || DEFAULT_WORKSPACE_ID
    );
  } catch (error) {
    return jsonResponse(
      { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
      400
    );
  }

  const dto = await getAdminClientProfile(workspaceId);
  const integrations = await resolveClientIntegrations(dto.workspaceId, dto.profile);
  return jsonResponse({
    ok: true,
    ...dto,
    exports: buildClientProfileExports(dto.workspaceId, dto.profile, dto.updatedAt),
    integrations,
  });
}

export async function PUT(request: Request) {
  const auth = authorizePlatformAdminFromRequest(request);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }
  const sameOrigin = verifyAdminSameOrigin(request, auth.actor);
  if (!sameOrigin.ok) {
    return jsonResponse({ error: sameOrigin.error }, sameOrigin.status);
  }

  const parsed = await readJsonBody(request, MAX_PROFILE_JSON_BYTES);
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, parsed.status);
  }

  const workspaceIdRaw =
    typeof parsed.data.workspaceId === "string"
      ? parsed.data.workspaceId
      : DEFAULT_WORKSPACE_ID;

  const saved = await saveAdminClientProfile({
    workspaceId: workspaceIdRaw,
    input: parsed.data.profile ?? parsed.data,
    actor: auth.actor,
  });
  if (!saved.ok) {
    return jsonResponse(
      { error: saved.error, errors: saved.errors },
      saved.status
    );
  }

  const integrations = await resolveClientIntegrations(
    saved.dto.workspaceId,
    saved.dto.profile
  );
  return jsonResponse({
    ok: true,
    ...saved.dto,
    exports: buildClientProfileExports(
      saved.dto.workspaceId,
      saved.dto.profile,
      saved.dto.updatedAt
    ),
    integrations,
  });
}

export async function POST(request: Request) {
  const auth = authorizePlatformAdminFromRequest(request);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status);
  }
  const sameOrigin = verifyAdminSameOrigin(request, auth.actor);
  if (!sameOrigin.ok) {
    return jsonResponse({ error: sameOrigin.error }, sameOrigin.status);
  }

  const parsed = await readJsonBody(request, MAX_ACTION_JSON_BYTES);
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, parsed.status);
  }

  const action = typeof parsed.data.action === "string" ? parsed.data.action : "";
  const workspaceIdRaw =
    typeof parsed.data.workspaceId === "string"
      ? parsed.data.workspaceId
      : DEFAULT_WORKSPACE_ID;

  if (action === "create_invite") {
    const ttlDays =
      typeof parsed.data.ttlDays === "number" && Number.isFinite(parsed.data.ttlDays)
        ? parsed.data.ttlDays
        : 7;
    const res = await createClientProfileInvite({
      workspaceId: workspaceIdRaw,
      actor: auth.actor,
      ttlDays,
    });
    if (!res.ok) {
      return jsonResponse({ error: res.error }, res.status);
    }
    const { origin } = resolveRequestOrigin(request.headers);
    return jsonResponse({
      ok: true,
      inviteUrl: `${origin}/onboarding/${res.rawToken}`,
      expiresAt: res.expiresAt,
      inviteSummary: res.inviteSummary,
    });
  }

  if (action === "revoke_invite") {
    const res = await revokeClientProfileInvite({
      workspaceId: workspaceIdRaw,
      actor: auth.actor,
    });
    if (!res.ok) {
      return jsonResponse({ error: res.error }, res.status);
    }
    return jsonResponse({
      ok: true,
      inviteSummary: res.inviteSummary,
    });
  }

  if (action === "apply_modules") {
    const res = await applyClientProfileModules({
      workspaceId: workspaceIdRaw,
      actor: auth.actor,
    });
    if (!res.ok) {
      return jsonResponse({ error: res.error }, res.status);
    }
    const dto = await getAdminClientProfile(workspaceIdRaw);
    const integrations = await resolveClientIntegrations(dto.workspaceId, dto.profile);
    return jsonResponse({ ok: true, applied: res.applied, integrations });
  }

  return jsonResponse({ error: "Неизвестное действие" }, 400);
}
