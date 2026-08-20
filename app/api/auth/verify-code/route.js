import { NextResponse } from "next/server";
import { isValidStudentId, requiresVerification } from "@/lib/studentAuth";
import { verifyCode } from "@/lib/otp";
import { studentCookie } from "@/lib/session";
import { dbLimit, recordHit, clearHits } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// 코드 입력 자체에도 IP 제한을 겁니다.
// 코드당 시도 횟수(lib/otp.js)만으로는, 코드를 계속 새로 받아가며 대입하는 걸 못 막습니다.
const IP_LIMIT = 15;
const IP_WINDOW_MS = 15 * 60 * 1000;

export async function POST(request) {
  if (!requiresVerification()) {
    return NextResponse.json({ error: "메일 로그인이 설정되지 않았습니다." }, { status: 503, headers: NO_STORE });
  }

  let studentId, code;
  try {
    ({ studentId, code } = await request.json());
  } catch {
    return NextResponse.json({ error: "요청 형식이 올바르지 않습니다." }, { status: 400, headers: NO_STORE });
  }

  if (!isValidStudentId(studentId)) {
    return NextResponse.json({ error: "학번 형식을 확인해 주세요." }, { status: 400, headers: NO_STORE });
  }
  const normalizedId = studentId.toLowerCase();

  const ip = getClientIp(request);
  const limit = await dbLimit("login_verify_ip", ip, IP_LIMIT, IP_WINDOW_MS);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "시도가 너무 많습니다. 잠시 후 다시 시도해 주세요." },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(limit.retryAfterSec) } }
    );
  }
  await recordHit("login_verify_ip", ip, false);

  const result = await verifyCode(normalizedId, code);
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: 401, headers: NO_STORE });
  }

  await clearHits("login_verify_ip", ip);

  // 여기부터가 핵심입니다. 학번은 이제 클라이언트가 보내는 값이 아니라
  // 서버가 서명해서 httpOnly 쿠키에 담은 값입니다.
  const cookie = studentCookie(normalizedId);
  const response = NextResponse.json({ ok: true, studentId: normalizedId }, { headers: NO_STORE });
  response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}
