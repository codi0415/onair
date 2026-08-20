import { supabaseAdmin } from "./supabaseAdmin";

// 메모리 제한기는 Edge 런타임에서도 쓰이므로 의존성 없는 파일로 분리해 두었습니다.
export { memoryLimit } from "./memoryRateLimit";

// 요청 폭주(스크래핑, 무차별 대입, 자동 신청 봇, 애플리케이션 계층 DDoS)를 막는 두 가지 제한기입니다.
//
// 왜 두 개인가:
//   - memoryLimit : 인스턴스 메모리에만 기록. DB를 전혀 안 건드려서 "폭주 중에도" 비용이 0입니다.
//                   대신 Vercel은 인스턴스가 여러 개라 한 사람이 여러 인스턴스에 흩어지면
//                   실효 한도가 인스턴스 수만큼 늘어납니다. 대량 트래픽 1차 차단용입니다.
//   - dbLimit     : Supabase에 기록해 인스턴스가 달라도 정확히 셉니다. 대신 DB 왕복이 듭니다.
//                   비밀번호 대입처럼 "한 번도 새면 안 되는" 경로에만 씁니다.
//
// ⚠ 한계를 분명히 해둡니다: 이 파일은 **애플리케이션 계층** 남용을 막습니다.
//   네트워크 계층 대용량 DDoS(초당 수십만 패킷)는 코드로 막을 수 없고, Vercel WAF /
//   Attack Challenge Mode / Spend Management로 막아야 합니다. SECURITY.md 참고.

// ---------------------------------------------------------------------------
// 2) DB 기반 정확한 카운터 (인증 경로 전용)
// ---------------------------------------------------------------------------

/**
 * bucket: "admin_login" 같은 용도 이름, key: IP 등 식별자.
 * DB 오류 시 **막는 쪽(fail-closed)** 을 택합니다.
 * 검색 캐시와 달리 여기서 통과시키면 무차별 대입이 그대로 열리기 때문입니다.
 *
 * @returns {Promise<{ ok: boolean, retryAfterSec: number }>}
 */
export async function dbLimit(bucket, key, limit, windowMs) {
  const since = new Date(Date.now() - windowMs).toISOString();

  try {
    const { count, error } = await supabaseAdmin
      .from("rate_limit_hits")
      .select("*", { count: "exact", head: true })
      .eq("bucket", bucket)
      .eq("key", key)
      .gte("hit_at", since);

    if (error) throw new Error(error.message);

    if ((count || 0) >= limit) {
      return { ok: false, reason: "limited", retryAfterSec: Math.ceil(windowMs / 1000) };
    }
    return { ok: true, reason: null, retryAfterSec: 0 };
  } catch (err) {
    console.error(`레이트 리밋 조회 실패(${bucket}):`, err.message);
    // 셀 수 없으면 통과시키지 않습니다. 다만 "한도 초과"와 "확인 불가"는 다른 상황이므로
    // 구분해서 알려줍니다 — 안 그러면 DB 장애를 계속 "시도가 너무 많습니다"로 오해하게 됩니다.
    return { ok: false, reason: "unavailable", retryAfterSec: 30 };
  }
}

// 시도를 기록합니다. 성공/실패 모두 남겨야 "성공할 때까지 반복"을 셀 수 있습니다.
export async function recordHit(bucket, key, success = false) {
  try {
    await supabaseAdmin.from("rate_limit_hits").insert({ bucket, key, success });
    // 오래된 기록은 가끔씩만 정리합니다(매번 지우면 낭비).
    if (Math.random() < 0.02) {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      await supabaseAdmin.from("rate_limit_hits").delete().lt("hit_at", cutoff);
    }
  } catch (err) {
    console.error(`레이트 리밋 기록 실패(${bucket}):`, err.message);
  }
}

// 로그인에 성공하면 그 IP의 실패 누적을 지워줍니다.
// (평소 자주 쓰는 방송부원이 오타 몇 번으로 15분 잠기는 일을 줄입니다.)
export async function clearHits(bucket, key) {
  try {
    await supabaseAdmin.from("rate_limit_hits").delete().eq("bucket", bucket).eq("key", key);
  } catch (err) {
    console.error(`레이트 리밋 초기화 실패(${bucket}):`, err.message);
  }
}

// 429 응답을 만들 때 쓰는 공통 헤더.
export function retryAfterHeaders(retryAfterSec) {
  return {
    "Retry-After": String(retryAfterSec),
    "Cache-Control": "no-store",
  };
}
