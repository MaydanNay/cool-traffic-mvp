import { NextResponse } from "next/server";
import { authorizeCrmFromRequest } from "@/lib/crm-auth";
import {
  buildPublicReviewUrl,
  createReputationRequestForActor,
  listReputationRequestsForActor,
} from "@/lib/reputation-service";
import { verifyCookieRequestOrigin } from "@/lib/sales-call-audit-service";
import { isWorkspaceModuleEnabled } from "@/lib/workspace-modules";

const MAX_JSON_BYTES = 16 * 1024;
const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function jsonResponse(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: SECURITY_HEADERS });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await authorizeCrmFromRequest(request, url.searchParams.get("workspaceId"));
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      403
    );
  }

  const res = await listReputationRequestsForActor(auth.actor, {
    status: url.searchParams.get("status"),
  });

  const origin =
    request.headers.get("x-forwarded-proto") && (request.headers.get("x-forwarded-host") || request.headers.get("host"))
      ? `${request.headers.get("x-forwarded-proto")!.split(",")[0].trim()}://${(request.headers.get("x-forwarded-host") || request.headers.get("host")!).split(",")[0].trim()}`
      : undefined;

  return jsonResponse({
    workspaceId: auth.actor.workspaceId,
    requests: res.requests.map((r) => ({
      ...r,
      reviewUrl: buildPublicReviewUrl(r.token, origin),
    })),
    summary: res.summary,
    telegramBotConfigured: res.telegramBotConfigured,
  });
}

export async function POST(request: Request) {
  const csrf = verifyCookieRequestOrigin(request);
  if (!csrf.ok) return jsonResponse({ error: csrf.error }, csrf.status);

  const rawText = await request.text().catch(() => "");
  if (Buffer.byteLength(rawText, "utf8") > MAX_JSON_BYTES) {
    return jsonResponse({ error: "Слишком большой размер JSON-запроса" }, 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Некорректный JSON" }, 400);
  }

  const rec = body as Record<string, unknown>;
  const auth = await authorizeCrmFromRequest(
    request,
    typeof rec.workspaceId === "string" ? rec.workspaceId : null
  );
  if (!auth.ok) return jsonResponse({ error: auth.error }, auth.status);

  const enabled = await isWorkspaceModuleEnabled(auth.actor.workspaceId, "ai_reputation", {
    fallback: false,
  });
  if (!enabled) {
    return jsonResponse(
      { error: "Модуль AI-репутации (ai_reputation) отключён для этого workspace" },
      403
    );
  }

  const origin = request.headers.get("origin") || undefined;

  try {
    const res = await createReputationRequestForActor({
      actor: auth.actor,
      clientName: typeof rec.clientName === "string" ? rec.clientName : null,
      phone: typeof rec.phone === "string" ? rec.phone : null,
      branchName: typeof rec.branchName === "string" ? rec.branchName : null,
      dealId: typeof rec.dealId === "string" ? rec.dealId : null,
      sendWhatsApp: Boolean(rec.sendWhatsApp),
      demoNegative: Boolean(rec.demoNegative),
      origin,
    });
    if (!res.ok) return jsonResponse({ error: res.error }, res.status);
    return jsonResponse(
      {
        ok: true,
        request: { ...res.request, reviewUrl: res.reviewUrl },
        reviewUrl: res.reviewUrl,
      },
      201
    );
  } catch (error) {
    console.error("[api/crm/reputation POST] ошибка", {
      workspaceId: auth.actor.workspaceId,
      message: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return jsonResponse({ error: "Не удалось создать запрос отзыва" }, 500);
  }
}
