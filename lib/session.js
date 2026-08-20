import { signToken, verifyToken, sha256 } from "./crypto";

// 로그인 상태를 담는 쿠키를 만들고 읽습니다.
//
// 설계 원칙:
//   1) httpOnly  — JavaScript가 못 읽습니다. XSS가 나도 세션을 훔쳐갈 수 없습니다.
//                  (예전 방식은 관리자 비밀번호를 sessionStorage에 평문으로 뒀습니다.)
//   2) secure    — HTTPS에서만 전송.
//   3) sameSite  — 다른 사이트에서 온 요청에는 쿠키가 붙지 않습니다 = CSRF 차단.
//   4) 서명      — 값이 조작되면 verifyToken이 null을 돌려줍니다. 서버는 쿠키 내용을 신뢰하되,
//                  그 신뢰는 "우리 키로 서명됐다"는 사실에서만 나옵니다.
//   5) 만료      — 토큰 안에 만료 시각이 들어 있어, 쿠키 maxAge를 늘려도 서버가 거절합니다.

export const STUDENT_COOKIE = "onair_student";
export const ADMIN_COOKIE = "onair_admin";

export const STUDENT_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 2주
export const ADMIN_TTL_MS = 1000 * 60 * 60 * 8; //  8시간 (방송부 작업 한 세션 분량)

// 이 값을 바꾸면 발급된 모든 세션이 한 번에 무효가 됩니다(전체 강제 로그아웃).
// 사고가 의심될 때 Vercel 환경변수에서 숫자만 올리고 Redeploy 하면 됩니다.
function epoch() {
  return process.env.SESSION_EPOCH || "1";
}

function baseCookieOptions(maxAgeMs) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax", // OAuth 리디렉트로 돌아올 때 쿠키가 살아 있어야 해서 strict 대신 lax
    path: "/",
    maxAge: Math.floor(maxAgeMs / 1000),
  };
}

// --- 학생 세션 -------------------------------------------------------------

export function studentCookie(studentId) {
  return {
    name: STUDENT_COOKIE,
    value: signToken({ sub: studentId, role: "student", v: epoch() }, STUDENT_TTL_MS),
    options: baseCookieOptions(STUDENT_TTL_MS),
  };
}

/** 쿠키에서 검증된 학번을 꺼냅니다. 없거나 조작됐으면 null. */
export function readStudentSession(request) {
  const raw = request.cookies?.get(STUDENT_COOKIE)?.value;
  const payload = verifyToken(raw);
  if (!payload || payload.role !== "student") return null;
  if (payload.v !== epoch()) return null; // 전체 무효화된 세션
  return typeof payload.sub === "string" ? payload.sub : null;
}

// --- 방송부(관리자) 세션 ---------------------------------------------------

// 세션을 "현재 비밀번호"에 묶어둡니다. ADMIN_PASSWORD를 바꾸면 지문이 달라져
// 이미 발급된 관리자 세션이 전부 즉시 무효가 됩니다. 사고 대응 때 중요합니다.
function adminFingerprint() {
  return sha256(`${process.env.ADMIN_PASSWORD || ""}|${epoch()}`).slice(0, 16);
}

export function adminCookie() {
  return {
    name: ADMIN_COOKIE,
    value: signToken({ role: "admin", fp: adminFingerprint() }, ADMIN_TTL_MS),
    options: baseCookieOptions(ADMIN_TTL_MS),
  };
}

export function readAdminSession(request) {
  const raw = request.cookies?.get(ADMIN_COOKIE)?.value;
  const payload = verifyToken(raw);
  if (!payload || payload.role !== "admin") return false;
  return payload.fp === adminFingerprint();
}

// --- 삭제(로그아웃) --------------------------------------------------------

export function clearedCookie(name) {
  return {
    name,
    value: "",
    options: { ...baseCookieOptions(0), maxAge: 0 },
  };
}
