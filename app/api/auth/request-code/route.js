import { NextResponse } from "next/server";
import { isValidStudentId, requiresVerification, EMAIL_DOMAIN } from "@/lib/studentAuth";
import { issueCode } from "@/lib/otp";
import { sendLoginCode } from "@/lib/mailer";
import { dbLimit, recordHit } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// 학교 메일로 로그인 코드를 보냅니다.
//
// 두 가지를 함께 제한합니다:
//   - IP당      : 한 사람이 여러 학번으로 코드를 흩뿌리는 것(메일 폭탄)을 막습니다.
//   - 학번당    : 특정 학생의 메일함에 코드가 쏟아지는 것을 막습니다.
const IP_LIMIT = 6;
const IP_WINDOW_MS = 10 * 60 * 1000;
const ID_LIMIT = 3;
const ID_WINDOW_MS = 10 * 60 * 1000;

export async function POST(request) {
  if (!requiresVerification()) {
    return NextResponse.json(
      { error: "메일 로그인이 아직 설정되지 않았습니다. 방송부에 문의해 주세요." },
      { status: 503, headers: NO_STORE }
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
      { error: `메일 앞자리 형식을 확인해 주세요. (예: 23105)` },
      { status: 400, headers: NO_STORE }
    );
  }
  const normalizedId = studentId.toLowerCase();

  const ip = getClientIp(request);
  const [byIp, byId] = await Promise.all([
    dbLimit("login_code_ip", ip, IP_LIMIT, IP_WINDOW_MS),
    dbLimit("login_code_id", normalizedId, ID_LIMIT, ID_WINDOW_MS),
  ]);

  if (!byIp.ok || !byId.ok) {
    return NextResponse.json(
      { error: "코드 요청이 너무 잦습니다. 10분 뒤에 다시 시도해 주세요." },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(byIp.retryAfterSec, byId.retryAfterSec)) } }
    );
  }

  await Promise.all([
    recordHit("login_code_ip", ip, true),
    recordHit("login_code_id", normalizedId, true),
  ]);

  const code = await issueCode(normalizedId);
  if (!code) {
    return NextResponse.json(
      { error: "지금 코드를 만들 수 없습니다. 잠시 후 다시 시도해 주세요." },
      { status: 503, headers: NO_STORE }
    );
  }

  const mail = await sendLoginCode(normalizedId, code);

  // 메일 발송 결과와 무관하게 같은 응답을 돌려줍니다.
  // "그 학번은 메일이 없다" 같은 차이를 노출하면 어떤 학번이 실재하는지 알아낼 수 있습니다.
  if (!mail.sent) console.error("로그인 코드 메일 실패:", mail.error || mail.skipped);

  return NextResponse.json(
    { ok: true, sentTo: `${normalizedId}@${EMAIL_DOMAIN}` },
    { headers: NO_STORE }
  );
}
