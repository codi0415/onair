import { NextResponse } from "next/server";
import { getStudent, EMAIL_DOMAIN } from "@/lib/studentAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 화면이 "지금 누구로 로그인되어 있는지" 확인하는 데 씁니다.
// 학번은 쿠키에서만 나오므로, 이 응답을 클라이언트가 조작해도 서버 판단은 바뀌지 않습니다.
export async function GET(request) {
  const studentId = getStudent(request);
  return NextResponse.json(
    studentId
      ? { authenticated: true, studentId, email: `${studentId}@${EMAIL_DOMAIN}` }
      : { authenticated: false },
    { headers: { "Cache-Control": "no-store" } }
  );
}
