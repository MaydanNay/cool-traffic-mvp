import { NextResponse } from "next/server";
import { adminSessionCookieOptions, AGENT_ADMIN_COOKIE } from "@/lib/password-auth";

export async function POST() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set(AGENT_ADMIN_COOKIE, "", {
    ...adminSessionCookieOptions(0),
    maxAge: 0,
  });
  return response;
}
