// 울산과학고 2026학년도 학사일정 → "이 날 기상곡이 나가는가?" 판정.
//
// 출처: 학교 홈페이지 > 학교생활 > 학사일정 및 행사 > 연중행사표 (2026학년도 연간학사일정표 PNG 2장)
//   http://www.ushs.hs.kr/ushs-h/MABAFAIAB/
// 이미지라서 자동으로 못 읽습니다. 아래 표는 사람이 보고 옮겨 적은 것이고,
// **학교가 일정을 바꾸면 여기도 손으로 고쳐야 합니다.** (학기마다 한 번 확인하면 충분합니다)
//
// 판정 기준: 기숙사 기상곡이므로 "학생이 아침에 학교에 있는 평일"에만 나갑니다.
//   방송 O = 학기 중 · 평일 · 공휴일/재량휴업일 아님
//   방송 X = 주말 · 공휴일 · 재량휴업일 · 방학 · 학기 밖
// 시험기간처럼 "학교는 하는데 방송을 트는지 애매한" 날은 막지 않고 경고만 띄웁니다.
// 실제로 트는지 여부는 방송부만 알기 때문에, 코드가 임의로 정하지 않습니다.

export const CALENDAR_YEAR_LABEL = "2026학년도";
export const CALENDAR_SOURCE = "울산과학고 홈페이지 연중행사표";

// 학기 구간 (개학일 ~ 방학식). 양끝 포함.
const TERMS = [
  { name: "1학기", start: "2026-03-03", end: "2026-07-22" },
  { name: "2학기", start: "2026-08-18", end: "2026-12-30" },
  // 2월 등교기간: 개학(2/1) ~ 졸업식 및 종업식(2/5)
  { name: "학년말", start: "2027-02-01", end: "2027-02-05" },
];

// 학기 중이지만 학교에 안 나오는 날 (빨간 날 + 재량휴업일).
const CLOSED_DAYS = {
  "2026-03-02": "3.1절 대체공휴일",
  "2026-05-01": "재량휴업일",
  "2026-05-04": "재량휴업일(2·3학년)",
  "2026-05-05": "어린이날",
  "2026-05-08": "개교기념일",
  "2026-05-25": "부처님오신날 대체공휴일",
  "2026-06-03": "지방선거일",
  "2026-07-17": "제헌절",
  "2026-08-17": "광복절 대체공휴일",
  "2026-09-24": "추석연휴",
  "2026-09-25": "추석연휴",
  "2026-10-05": "개천절 대체공휴일",
  "2026-10-09": "한글날",
  "2026-11-24": "재량휴업일",
  "2026-12-25": "성탄절",
  "2027-01-01": "새해",
  "2027-02-08": "설연휴",
  "2027-02-09": "대체휴일",
};

// 학교는 열지만 아침 방송을 트는지 방송부가 판단해야 하는 날. 배정을 막지는 않습니다.
const CAUTION_DAYS = {
  "2026-04-21": "중간고사 1일차",
  "2026-04-22": "중간고사 2일차",
  "2026-04-23": "중간고사 3일차",
  "2026-04-24": "중간고사 4일차",
  "2026-04-27": "2·3학년 자연탐사(~4/30)",
  "2026-04-28": "2·3학년 자연탐사 / 1학년 해외이공계체험(~5/7)",
  "2026-04-29": "2·3학년 자연탐사 / 1학년 해외이공계체험",
  "2026-04-30": "2·3학년 자연탐사 / 1학년 해외이공계체험",
  "2026-05-06": "1학년 해외이공계체험",
  "2026-05-07": "1학년 해외이공계체험",
  "2026-07-02": "기말고사 1일차",
  "2026-07-03": "기말고사 2일차",
  "2026-07-06": "기말고사 3일차",
  "2026-07-07": "기말고사 4일차",
  "2026-07-22": "방학식",
  "2026-08-18": "개학",
  "2026-10-13": "중간고사 1일차",
  "2026-10-14": "중간고사 2일차",
  "2026-10-15": "중간고사 3일차",
  "2026-10-16": "중간고사 4일차",
  "2026-11-19": "대학수학능력시험 (휴업 여부 확인 필요)",
  "2026-11-23": "신입생 입학전형 (휴업 여부 확인 필요)",
  "2026-12-08": "1·2학년 기말고사 1일차",
  "2026-12-09": "1·2학년 기말고사 2일차",
  "2026-12-10": "1·2학년 기말고사 3일차",
  "2026-12-11": "1·2학년 기말고사 4일차",
  "2026-12-29": "빅뱅축제",
  "2026-12-30": "방학식",
  "2027-02-01": "개학",
  "2027-02-05": "졸업식 및 종업식",
};

// 방학 구간은 학기 구간의 여집합이라 따로 두지 않고, 안내 문구용으로만 이름을 붙입니다.
const BREAKS = [
  { name: "여름방학", start: "2026-07-23", end: "2026-08-17" },
  { name: "겨울방학", start: "2026-12-31", end: "2027-01-31" },
  { name: "봄방학", start: "2027-02-06", end: "2027-02-28" },
];

const WEEKDAY_LABEL = ["일", "월", "화", "수", "목", "금", "토"];

// "YYYY-MM-DD"만 받습니다. Date 객체를 쓰면 서버 시간대에 따라 하루가 밀립니다.
// 날짜 문자열끼리는 사전순 비교가 곧 시간순 비교라, 구간 판정에 그대로 씁니다.
function inRange(date, start, end) {
  return date >= start && date <= end;
}

/** 요일 (0=일). 시간대 영향을 받지 않도록 UTC 정오로 고정해서 계산합니다. */
export function weekdayOf(date) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}

export function weekdayLabel(date) {
  return WEEKDAY_LABEL[weekdayOf(date)];
}

/**
 * 그 날 기상곡이 나가는지 판정합니다.
 * 반환: { broadcast, reason, caution }
 *   broadcast — 방송하는 날이면 true
 *   reason    — 방송 안 하는 이유 (방송하는 날이면 null)
 *   caution   — 방송은 하지만 방송부가 확인해야 하는 날의 안내 (없으면 null)
 */
export function classifyDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { broadcast: false, reason: "날짜 형식 오류", caution: null };
  }

  const closed = CLOSED_DAYS[date];
  if (closed) return { broadcast: false, reason: closed, caution: null };

  const day = weekdayOf(date);
  if (day === 0 || day === 6) {
    return { broadcast: false, reason: "주말", caution: null };
  }

  const term = TERMS.find((t) => inRange(date, t.start, t.end));
  if (!term) {
    const br = BREAKS.find((b) => inRange(date, b.start, b.end));
    return { broadcast: false, reason: br ? br.name : "학사일정 밖", caution: null };
  }

  return { broadcast: true, reason: null, caution: CAUTION_DAYS[date] || null };
}

/** 방송하는 날이면 true. 달력에서 빠르게 걸러낼 때 씁니다. */
export function isBroadcastDay(date) {
  return classifyDate(date).broadcast;
}

/** date 이후(당일 포함) 처음 오는 방송일. 못 찾으면 null. */
export function nextBroadcastDay(date, limit = 120) {
  const [y, m, d] = date.split("-").map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d, 12));
  for (let i = 0; i < limit; i += 1) {
    const iso = cursor.toISOString().slice(0, 10);
    if (isBroadcastDay(iso)) return iso;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return null;
}

/** 안내 문구용 요약. 관리자 화면 상단에 그대로 보여줍니다. */
export function calendarSummary() {
  return {
    year: CALENDAR_YEAR_LABEL,
    source: CALENDAR_SOURCE,
    terms: TERMS,
    breaks: BREAKS,
    closedCount: Object.keys(CLOSED_DAYS).length,
    cautionCount: Object.keys(CAUTION_DAYS).length,
  };
}
