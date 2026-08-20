import { NextResponse } from "next/server";
import { clearedCookie, ADMIN_COOKIE } from "@/lib/session";
import { writeAudit } from "@/lib/adminAuth";
import { getClientIp } from "@/lib/clientIp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  await writeAudit({ action: "admin_logout", ip: getClientIp(request) });
  const cookie = clearedCookie(ADMIN_COOKIE);
  const response = NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}
