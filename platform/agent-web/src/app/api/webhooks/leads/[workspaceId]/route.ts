import { NextResponse } from "next/server";
import {
  getWebLeadWebhookConfig,
  processWebLeadWebhook,
  verifyWebLeadSecret,
} from "@/lib/web-lead-webhook";
import { normalizeWorkspaceId } from "@/lib/workspace-modules";

function extractProvidedToken(request: Request): string {
  const headerSecret = request.headers.get("x-webhook-secret")?.trim();
  if (headerSecret) return headerSecret;

  const tildaToken = request.headers.get("x-tilda-token")?.trim();
  if (tildaToken) return tildaToken;

  const authHeader = request.headers.get("authorization")?.trim() || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  try {
    const url = new URL(request.url);
    return url.searchParams.get("token")?.trim() || "";
  } catch {
    return "";
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> }
) {
  const { workspaceId: rawWs } = await context.params;
  let workspaceId: string;
  try {
    workspaceId = normalizeWorkspaceId(rawWs);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Некорректный workspaceId" },
      { status: 400 }
    );
  }

  const config = await getWebLeadWebhookConfig(workspaceId);
  if (!config.secretValue) {
    return NextResponse.json(
      { error: `${config.secretEnvRef} не настроен` },
      { status: 503 }
    );
  }

  const provided = extractProvidedToken(request);
  if (!provided || !verifyWebLeadSecret(config.secretValue, provided)) {
    return NextResponse.json({ error: "Неверный токен вебхука" }, { status: 401 });
  }

  if (!config.enabled) {
    return NextResponse.json({
      ok: true,
      ignored: true,
      reason: "module_disabled",
    });
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let rawPayload: Record<string, unknown> = {};

  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    const form = await request.formData().catch(() => null);
    if (!form) {
      return NextResponse.json({ error: "Некорректные данные формы" }, { status: 400 });
    }
    for (const [k, v] of form.entries()) {
      if (k.toLowerCase() === "token" || k.toLowerCase() === "secret") continue;
      if (typeof v === "string" && v.trim()) {
        rawPayload[k] = v.trim();
      }
    }
  } else {
    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Некорректный JSON" }, { status: 400 });
    }
    rawPayload = parsed as Record<string, unknown>;
  }

  try {
    const result = await processWebLeadWebhook({
      workspaceId,
      rawPayload,
      config,
    });
    return NextResponse.json(result);
  } catch (error) {
    console.error("[webhook/leads]", error);
    return NextResponse.json(
      { error: "Не удалось обработать заявку" },
      { status: 500 }
    );
  }
}
