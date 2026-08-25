// "이번 주"의 경계를 계산합니다.
//
// weeklyQuota.js에서 떼어낸 이유: 학생 화면이 "8월 24일 – 8월 30일" 같은 주간 범위를
// 표시해야 하는데, weeklyQuota.js는 supabaseAdmin(서비스 롤 키)을 import합니다.
// 그걸 클라이언트 컴포넌트에서 부르면 서버 전용 모듈이 번들에 딸려 들어옵니다.
// 여기에는 순수 계산만 두어 서버·브라우저 양쪽에서 같은 함수를 쓰게 합니다.
//
// 기준: 한국 시간(KST, UTC+9) **월요일 00:00** 시작.
// 굴러가는 7일로 하면 학생마다 초기화 시점이 달라 언제 풀리는지 안내할 수가 없습니다.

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

// UTC 시각을 "한국 날짜" YYYY-MM-DD로. 서버가 어느 리전에 있든 같은 값이 나옵니다.
export function kstDateKey(value = new Date()) {
  const t = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(t.getTime())) return null;
  return new Date(t.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

// 이번 주 월요일~일요일의 날짜 키. 화면에 "8월 24일 – 8월 30일"로 쓰입니다.
export function kstWeekDays(now = new Date()) {
  const { startUtc } = kstWeekRange(now);
  return {
    first: kstDateKey(startUtc),
    last: kstDateKey(new Date(startUtc.getTime() + 6 * DAY_MS)),
  };
}
