import { NextResponse } from "next/server";
import { attemptAdminLogin, requireAdmin } from "@/lib/adminAuth";
import { adminCookie, clearedCookie, ADMIN_COOKIE } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// 방송부 로그인. 비밀번호는 **이 요청 한 번만** 서버로 갑니다.
// 이후 모든 요청은 httpOnly 쿠키로 인증하므로, 브라우저 어디에도 비밀번호가 남지 않습니다.
export async function POST(request) {
  let password;
  try {
    ({ password } = await request.json());
  } catch {
    return NextResponse.json({ error: "요청 형식이 올바르지 않습니다." }, { status: 400, headers: NO_STORE });
  }

  const result = await attemptAdminLogin(request, password);
  if (!result.ok) return result.response;

  const cookie = adminCookie();
  const response = NextResponse.json({ ok: true }, { headers: NO_STORE });
  response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}

// 대시보드가 새로고침될 때 "아직 로그인 상태인지"만 확인합니다.
export async function GET(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) {
    // 만료된 쿠키가 남아 있으면 지워서 다음 요청부터는 헛되이 보내지 않게 합니다.
    const cleared = clearedCookie(ADMIN_COOKIE);
    const response = NextResponse.json({ authenticated: false }, { status: 401, headers: NO_STORE });
    response.cookies.set(cleared.name, cleared.value, cleared.options);
    return response;
  }
  return NextResponse.json({ authenticated: true }, { headers: NO_STORE });
}
