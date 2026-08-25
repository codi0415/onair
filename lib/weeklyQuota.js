import { supabaseAdmin } from "./supabaseAdmin";
import { kstWeekRange } from "./kstWeek";

// 한 학생이 일정 기간에 신청할 수 있는 곡 수를 제한합니다.
// 제한이 없으면 한 명이 자기 최애곡을 몰아서 넣었을 때 다른 학생 신청이 목록 뒤로 밀립니다.
//
// 원래는 "하루 3곡"이었는데, 신청이 몰려 대기열이 감당이 안 되면서 "1주일 3곡"으로 바꿨습니다.
// 주 경계 계산은 lib/kstWeek.js에 있습니다(학생 화면도 같은 함수를 씁니다).

export const WEEKLY_LIMIT = 3;

// 이번 주에 몇 곡 신청했는지 / 몇 곡 더 가능한지.
// 반려된 곡은 학생 잘못이 아닐 수 있어 한도에서 제외합니다(다시 신청할 수 있어야 하므로).
export async function getWeeklyUsage(studentId) {
  const { startUtc, endUtc } = kstWeekRange();

  const { count, error } = await supabaseAdmin
    .from("song_requests")
    .select("*", { count: "exact", head: true })
    .eq("student_id", studentId)
    .neq("status", "rejected")
    .gte("created_at", startUtc.toISOString())
    .lt("created_at", endUtc.toISOString());

  if (error) {
    // 예전에는 여기서 "한도가 다 남았다"고 답해 그대로 통과시켰습니다.
    // 그러면 DB가 흔들리는 동안(또는 공격자가 DB를 고갈시킨 동안) 한도가 통째로 사라집니다.
    // 지금은 unknown을 그대로 올려보내고, 호출부가 신청을 거절합니다.
    // 어차피 저장(insert)도 같은 DB를 쓰므로, 여기서 막아도 잃는 기능은 없습니다.
    console.error("주간 신청 수 조회 실패:", error.message);
    return { used: 0, limit: WEEKLY_LIMIT, remaining: 0, unknown: true };
  }

  const used = count || 0;
  return {
    used,
    limit: WEEKLY_LIMIT,
    remaining: Math.max(0, WEEKLY_LIMIT - used),
    unknown: false,
  };
}
