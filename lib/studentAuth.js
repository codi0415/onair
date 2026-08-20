import { NextResponse } from "next/server";
import { readStudentSession } from "./session";

// 학생 신원 확인의 단일 진입점입니다.
//
// 예전 구조의 핵심 문제는 "학번을 안다 = 본인이다"였습니다. 학번은 비밀이 아니므로
// 그건 신원 확인이 아니라 그냥 이름표였습니다. 이제 학번은 **요청 본문/쿼리에서 절대 읽지 않고**
// 서버가 발급한 서명 쿠키에서만 나옵니다.

export const EMAIL_DOMAIN = "ushs.hs.kr";

// 학교 메일 앞자리 규칙. 메일 발송 주소를 만드는 데도 쓰이므로,
// 주소 문법을 깨거나 다른 도메인으로 새지 않도록 보수적으로 좁힙니다.
export const STUDENT_ID_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,28}[a-zA-Z0-9])?$/;

export function isValidStudentId(value) {
  return typeof value === "string" && value.length >= 2 && value.length <= 30 && STUDENT_ID_PATTERN.test(value);
}

/**
 * 이메일 주소에서 학번을 뽑아냅니다. 학교 도메인이 아니면 null.
 * 대소문자·앞뒤 공백을 정규화해서, 같은 사람이 다른 계정으로 보이지 않게 합니다.
 */
export function studentIdFromEmail(email) {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  const at = normalized.lastIndexOf("@");
  if (at < 1) return null;
  if (normalized.slice(at + 1) !== EMAIL_DOMAIN) return null;
  const local = normalized.slice(0, at);
  return isValidStudentId(local) ? local : null;
}

/** 로그인한 학생의 학번. 로그인 안 했으면 null. */
export function getStudent(request) {
  const studentId = readStudentSession(request);
  return studentId && isValidStudentId(studentId) ? studentId : null;
}

/**
 * 로그인 필수 경로에서 씁니다.
 * @returns {{ ok: true, studentId: string } | { ok: false, response: NextResponse }}
 */
export function requireStudent(request) {
  const studentId = getStudent(request);
  if (!studentId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "로그인이 필요합니다.", code: "AUTH_REQUIRED" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
  return { ok: true, studentId };
}

/**
 * 학교 메일 인증(6자리 코드)을 요구할지 여부.
 *
 * true  = 메일로 코드를 받아야 로그인 (본인 확인됨)
 * false = 메일 앞자리를 입력하면 바로 로그인 (본인 확인 없음, 예전 방식)
 *
 * 메일을 보낼 수 없는 상태(RESEND_API_KEY / MAIL_FROM 미설정)에서 인증을 요구하면
 * 아무도 로그인할 수 없으므로, 보낼 수 있을 때만 켜집니다.
 * 보낼 수 있는데도 앞자리 방식을 유지하고 싶으면 REQUIRE_EMAIL_VERIFICATION=false 로 두세요.
 */
export function requiresVerification() {
  const canSendMail = Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
  if (!canSendMail) return false;
  return process.env.REQUIRE_EMAIL_VERIFICATION !== "false";
}

/** 화면이 어떤 로그인 폼을 보여줄지 정하는 데 씁니다. */
export function enabledAuthMethods() {
  return {
    // "email" = 메일 코드 인증, "claim" = 앞자리만 입력
    mode: requiresVerification() ? "email" : "claim",
    email: requiresVerification(),
  };
}
