import { NextResponse } from "next/server";
import { isValidStudentId, requiresVerification, EMAIL_DOMAIN } from "@/lib/studentAuth";
import { studentCookie } from "@/lib/session";
import { dbLimit, recordHit } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { writeAudit } from "@/lib/adminAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// 메일 앞자리를 입력하면 그 값으로 세션 쿠키를 발급합니다. 본인 확인은 하지 않습니다.
//
// ⚠ 이 경로가 무엇을 지키고 무엇을 못 지키는지 분명히 해둡니다.
//
//   지키는 것:
//     학번을 **파라미터로 받는 조회 경로가 없습니다.** 학번은 오직 이 쿠키에서만 나오므로,
//     `?studentId=` 숫자를 바꿔가며 전교생 신청 내역을 긁는 것(어제 발견된 그 방식)은 불가능합니다.
//     학번을 바꾸려면 매번 이 엔드포인트를 다시 호출해야 하고, 그건 아래 레이트 리밋과
//     감사 로그에 그대로 걸립니다.
//
//   못 지키는 것:
//     누군가 특정 학생의 학번을 알고 그 값으로 입력하면 그 학생의 신청 내역을 볼 수 있고,
//     그 이름으로 신청할 수도 있습니다. 이건 "본인 확인을 하지 않는다"는 선택의 직접적인 결과이며
//     코드로는 메울 수 없습니다. 학교 메일 인증(MAIL_FROM)을 켜면 사라집니다.
//
// 한 IP가 서로 다른 학번을 계속 바꿔가며 요청하는 건 정상 사용이 아닙니다.
// 학교 공용 와이파이처럼 여러 명이 같은 IP를 쓰는 환경을 고려해 넉넉하게 잡되,
// 자동화된 대량 수집은 걸리는 선으로 둡니다. (쿠키가 2주짜리라 보통 학생은 한 번만 호출합니다.)
const HOURLY_LIMIT = 100;
const HOURLY_WINDOW_MS = 60 * 60 * 1000;
const DAILY_LIMIT = 400;
const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function POST(request) {
  // 메일 인증이 켜져 있으면 이 경로는 아예 닫습니다.
  // 두 방식이 동시에 열려 있으면, 약한 쪽으로 우회하면 그만이라 강한 쪽이 무의미해집니다.
  if (requiresVerification()) {
    return NextResponse.json(
      { error: "학교 메일 인증으로 로그인해 주세요.", code: "VERIFICATION_REQUIRED" },
      { status: 409, headers: NO_STORE }
    );
  }

  let studentId;
  try {
    ({ studentId } = await request.json());
  } catch {
    return NextResponse.json({ error: "요청 형식이 올바르지 않습니다." }, { status: 400, headers: NO_STORE });
  }

  if (!isValidStudentId(studentId)) {
    return NextResponse.json(
      { error: "영문/숫자 2~30자로 입력해 주세요. (@ 앞부분만, 예: 23105)" },
      { status: 400, headers: NO_STORE }
    );
  }
  const normalizedId = String(studentId).toLowerCase();

  const ip = getClientIp(request);
  const [hourly, daily] = await Promise.all([
    dbLimit("id_claim_hour", ip, HOURLY_LIMIT, HOURLY_WINDOW_MS),
    dbLimit("id_claim_day", ip, DAILY_LIMIT, DAILY_WINDOW_MS),
  ]);

  if (!hourly.ok || !daily.ok) {
    const failed = !hourly.ok ? hourly : daily;
    if (failed.reason === "unavailable") {
      return NextResponse.json(
        { error: "지금 확인이 어렵습니다. 잠시 후 다시 시도해 주세요." },
        { status: 503, headers: { ...NO_STORE, "Retry-After": "30" } }
      );
    }
    // 대량 수집 시도로 보이는 상황은 기록해 둡니다.
    await writeAudit({
      action: "id_claim_rate_limited",
      detail: `학번 전환 과다 (${normalizedId})`,
      ip,
    });
    return NextResponse.json(
      { error: "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요." },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(failed.retryAfterSec) } }
    );
  }

  await Promise.all([
    recordHit("id_claim_hour", ip, true),
    recordHit("id_claim_day", ip, true),
  ]);

  const cookie = studentCookie(normalizedId);
  const response = NextResponse.json(
    { ok: true, studentId: normalizedId, email: `${normalizedId}@${EMAIL_DOMAIN}`, verified: false },
    { headers: NO_STORE }
  );
  response.cookies.set(cookie.name, cookie.value, cookie.options);
  return response;
}
