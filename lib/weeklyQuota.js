import { supabaseAdmin } from "./supabaseAdmin";

// 한 학생이 일정 기간에 신청할 수 있는 곡 수를 제한합니다.
// 제한이 없으면 한 명이 자기 최애곡을 몰아서 넣었을 때 다른 학생 신청이 목록 뒤로 밀립니다.
//
// 원래는 "하루 3곡"이었는데, 신청이 몰려 대기열이 감당이 안 되면서 "1주일 3곡"으로 바꿨습니다.
//
// "이번 주"는 한국 시간(KST, UTC+9) 기준 **월요일 00:00에 시작**합니다.
// 굴러가는 7일로 하면 학생마다 초기화 시점이 달라 언제 풀리는지 안내할 수가 없습니다.
// created_at은 timestamptz라 UTC로 저장되므로, 서버가 어느 리전에 있든(Vercel은 보통 UTC)
// 같은 결과가 나오도록 오프셋을 직접 계산합니다.
// 서버 로컬 시간대에 의존하면 주 경계 근처에서 학생마다 다른 주가 적용될 수 있습니다.

export const WEEKLY_LIMIT = 3;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// 지금 시각 기준 "한국의 이번 주"가 UTC로 언제 시작하고 끝나는지 돌려줍니다.
export function kstWeekRange(now = new Date()) {
  const kstNow = new Date(now.getTime() + KST_OFFSET_MS);
  // UTC 게터로 읽으면 KST 기준 연/월/일/요일이 됩니다.
  const kstMidnight = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate());
  // getUTCDay()는 일요일이 0입니다. 월요일을 주의 시작으로 삼으므로 6을 더해 보정합니다.
  const daysSinceMonday = (kstNow.getUTCDay() + 6) % 7;
  const startUtc = new Date(kstMidnight - daysSinceMonday * DAY_MS - KST_OFFSET_MS);
  const endUtc = new Date(startUtc.getTime() + 7 * DAY_MS);
  return { startUtc, endUtc };
}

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
