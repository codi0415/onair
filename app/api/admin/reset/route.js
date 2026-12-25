import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireAdmin, writeAudit } from "@/lib/adminAuth";
import { safeEqual } from "@/lib/crypto";
import { getClientIp } from "@/lib/clientIp";
import { kstDateKey } from "@/lib/kstWeek";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private, max-age=0" };

// 되돌릴 수 없는 대량 삭제입니다.
//
// 예전 구조의 문제: 확인 문구가 "삭제확인"으로 **코드에 하드코딩**되어 있었고
// 저장소가 공개라 누구나 볼 수 있었습니다. 즉 비밀번호만 뚫리면
// `curl -d '{"scope":"all","confirmText":"삭제확인"}'` 한 줄로 전교생 데이터가 사라졌습니다.
//
// 지금은 확인 문구를 **서버 환경변수**(ADMIN_RESET_PASSPHRASE)와 대조합니다.
// 코드에는 값이 없으므로 저장소를 봐도 알 수 없고, 비밀번호와 별개로 관리됩니다.
// 화면에서 "방송이 끝난 곡"은 날짜가 지난 예정곡까지 포함합니다. 지우는 범위도 그와 같아야 합니다.
function inScope(query, scope) {
  if (scope !== "played") return query.eq("status", scope);
  return query.or(`status.eq.played,and(status.eq.scheduled,scheduled_date.lt.${kstDateKey()})`);
}

export async function POST(request) {
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;

  let scope, confirmText;
  try {
    ({ scope, confirmText } = await request.json());
  } catch {
    return NextResponse.json({ error: "요청 형식이 올바르지 않습니다." }, { status: 400, headers: NO_STORE });
  }

  const allowedScopes = ["all", "played", "rejected"];
  if (!allowedScopes.includes(scope)) {
    return NextResponse.json({ error: "잘못된 scope입니다." }, { status: 400, headers: NO_STORE });
  }

  const expected = process.env.ADMIN_RESET_PASSPHRASE;
  if (!expected || expected.length < 8) {
    console.error("ADMIN_RESET_PASSPHRASE 미설정 — 대량 삭제를 거부했습니다.");
    return NextResponse.json(
      { error: "삭제 확인 문구가 서버에 설정되지 않았습니다. 방송부 담당자에게 문의해 주세요." },
      { status: 503, headers: NO_STORE }
    );
  }
  if (typeof confirmText !== "string" || !safeEqual(confirmText, expected)) {
    await writeAudit({ action: "reset_denied", detail: scope, ip: getClientIp(request) });
    return NextResponse.json({ error: "확인 문구가 일치하지 않습니다." }, { status: 400, headers: NO_STORE });
  }

  // 무엇이 얼마나 지워지는지 먼저 세어 감사 로그에 남깁니다.
  // 사고가 났을 때 "몇 건이 사라졌는지"조차 모르는 상황을 피하기 위한 것입니다.
  let countQuery = supabaseAdmin.from("song_requests").select("*", { count: "exact", head: true });
  if (scope !== "all") countQuery = inScope(countQuery, scope);
  const { count } = await countQuery;

  let query = supabaseAdmin.from("song_requests").delete();
  if (scope === "all") {
    // Supabase는 조건 없는 delete를 막아두는 경우가 있어, 항상 참인 조건을 명시적으로 둡니다.
    query = query.gte("created_at", "1970-01-01T00:00:00Z");
  } else {
    query = inScope(query, scope);
  }

  const { error } = await query;

  if (error) {
    console.error("대량 삭제 실패:", error.message);
    return NextResponse.json({ error: "삭제에 실패했습니다." }, { status: 500, headers: NO_STORE });
  }

  await writeAudit({
    action: "reset_executed",
    detail: `scope=${scope}, deleted=${count ?? "?"}`,
    ip: getClientIp(request),
  });

  return NextResponse.json({ ok: true, deleted: count ?? null }, { headers: NO_STORE });
}
