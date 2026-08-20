import { NextResponse } from "next/server";
import { safeEqual } from "./crypto";
import { readAdminSession } from "./session";
import { dbLimit, recordHit, clearHits } from "./rateLimit";
import { getClientIp } from "./clientIp";
import { supabaseAdmin } from "./supabaseAdmin";

// 방송부 전용 API의 인증입니다.
//
// 예전 방식의 문제:
//   - 매 요청에 비밀번호 원문을 헤더로 보냈고, 브라우저 sessionStorage에 평문 보관 → XSS 한 번에 유출
//   - 시도 횟수 제한이 전혀 없어 무제한 대입 가능 (서버리스라 병렬로 초당 수천 회)
//   - `!==` 비교라 응답 시간으로 정보가 샘
//
// 지금 방식:
//   - 비밀번호는 **로그인 순간 한 번만** 전송. 이후에는 httpOnly 서명 쿠키로만 인증
//   - IP별 시도 횟수 제한(DB 기반이라 인스턴스가 달라도 정확) + 실패 시 지연
//   - 상수 시간 비교
//   - ADMIN_PASSWORD를 바꾸면 발급된 세션이 전부 즉시 무효 (lib/session.js의 fingerprint)

const LOGIN_BUCKET = "admin_login";
const MAX_FAILS = 8;
const WINDOW_MS = 15 * 60 * 1000; // 15분
const FAIL_DELAY_MS = 800; // 실패마다 지연을 넣어 대입 속도를 물리적으로 떨어뜨립니다

// 인증 실패 응답은 항상 똑같아야 합니다.
// "비밀번호가 설정되지 않았다" 같은 메시지는 공격자에게 서버 상태를 알려줄 뿐입니다.
function unauthorized() {
  return NextResponse.json(
    { error: "인증에 실패했습니다.", code: "AUTH_REQUIRED" },
    { status: 401, headers: { "Cache-Control": "no-store" } }
  );
}

/**
 * 방송부 API 보호용. 쿠키만 확인하므로 DB를 건드리지 않습니다(빠르고, 폭주에도 안전).
 * @returns {{ ok: true } | { ok: false, response: NextResponse }}
 */
export function requireAdmin(request) {
  if (!process.env.ADMIN_PASSWORD) return { ok: false, response: unauthorized() };
  if (!readAdminSession(request)) return { ok: false, response: unauthorized() };
  return { ok: true };
}

/**
 * 로그인 시도. 성공하면 호출부가 쿠키를 심습니다.
 * @returns {Promise<{ ok: true } | { ok: false, response: NextResponse }>}
 */
export async function attemptAdminLogin(request, password) {
  const correct = process.env.ADMIN_PASSWORD;
  const ip = getClientIp(request);

  // 비밀번호가 서버에 없으면 로그인 자체가 불가능합니다. 상태는 로그로만 남깁니다.
  if (!correct || correct.length < 12) {
    console.error("ADMIN_PASSWORD 미설정 또는 너무 짧음(12자 이상 필요)");
    return { ok: false, response: unauthorized() };
  }

  const limit = await dbLimit(LOGIN_BUCKET, ip, MAX_FAILS, WINDOW_MS);
  if (!limit.ok) {
    if (limit.reason === "unavailable") {
      // DB를 못 읽어 시도 횟수를 셀 수 없는 상태입니다. 통과시키지는 않되,
      // "시도가 너무 많다"고 하면 원인을 영영 못 찾으므로 상태를 정확히 알려줍니다.
      return {
        ok: false,
        response: NextResponse.json(
          { error: "지금 로그인 확인이 어렵습니다(데이터베이스 응답 없음). 잠시 후 다시 시도해 주세요.", code: "UNAVAILABLE" },
          { status: 503, headers: { "Retry-After": "30", "Cache-Control": "no-store" } }
        ),
      };
    }
    await recordHit(LOGIN_BUCKET, ip, false);
    return {
      ok: false,
      response: NextResponse.json(
        { error: "로그인 시도가 너무 많습니다. 15분 뒤에 다시 시도해 주세요.", code: "RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": String(limit.retryAfterSec), "Cache-Control": "no-store" } }
      ),
    };
  }

  const ok = typeof password === "string" && password.length <= 200 && safeEqual(password, correct);
  await recordHit(LOGIN_BUCKET, ip, ok);

  if (!ok) {
    await new Promise((r) => setTimeout(r, FAIL_DELAY_MS));
    await writeAudit({ action: "admin_login_failed", ip });
    return { ok: false, response: unauthorized() };
  }

  await clearHits(LOGIN_BUCKET, ip);
  await writeAudit({ action: "admin_login_success", ip });
  return { ok: true };
}

/**
 * 방송부가 무엇을 했는지 남깁니다.
 * 공유 비밀번호 구조라 개인 식별은 안 되지만, 최소한 "언제 어디서 무엇이 지워졌는지"는 알아야
 * 사고가 났을 때 피해 범위를 판단할 수 있습니다.
 * 감사 로그 기록 실패가 본 작업을 막으면 안 되므로 예외를 밖으로 던지지 않습니다.
 */
export async function writeAudit({ action, targetId = null, detail = null, ip = null }) {
  try {
    await supabaseAdmin.from("admin_audit_log").insert({
      action,
      target_id: targetId,
      detail: detail ? String(detail).slice(0, 500) : null,
      ip,
    });
  } catch (err) {
    console.error("감사 로그 기록 실패:", err.message);
  }
}
