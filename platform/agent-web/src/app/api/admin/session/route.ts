import { NextResponse } from "next/server";
import { authorizeAdminFromRequest } from "@/lib/admin-auth";
import {
  AGENT_ADMIN_COOKIE,
  getCookieValue,
  isPasswordAuthConfigured,
  verifyPasswordSessionToken,
} from "@/lib/password-auth";

export async function GET(request: Request) {
  const auth = authorizeAdminFromRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const cookieToken = getCookieValue(request.headers.get("cookie"), AGENT_ADMIN_COOKIE);
  const passwordSession = verifyPasswordSessionToken(cookieToken);

  return NextResponse.json({
    ok: true,
    passwordAuthConfigured: isPasswordAuthConfigured(),
    via: passwordSession?.via ?? null,
    viaPassword: passwordSession?.via === "password",
    email: passwordSession?.email ?? null,
  });
}
