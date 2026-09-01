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
  // 겨울방학 중이지만 방과후 수업으로 등교하는 기간. 이때도 기상곡이 나갑니다.
  { name: "겨울방학 방과후", start: "2027-01-04", end: "2027-01-15" },
  // 2월 중간 개학: 개학(2/1) ~ 졸업식 및 종업식(2/5)
  { name: "중간 개학", start: "2027-02-01", end: "2027-02-05" },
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
  "2026-11-23": "신입생 입학전형",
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
  // 1/4~1/15는 방과후로 등교하므로 위 TERMS가 먼저 잡습니다(여기 구간은 안내 문구용).
  { name: "겨울방학", start: "2026-12-31", end: "2027-01-31" },
  { name: "봄방학", start: "2027-02-06", end: "2027-02-28" },
];

// ── 방송부가 화면에서 조정하는 부분 ──────────────────────────────────────────
//
// 위 표들은 연간 학사일정을 그대로 옮긴 것이라 코드를 고쳐야 바뀝니다.
// 그런데 실제 운영에서는 그걸로 안 되는 두 가지가 있습니다.
//
//   1) 방학 중에도 학교에 오는 기간이 있습니다(겨울방학 방과후 등).
//      학기 구간에 넣을 수는 없고, 방학이라고 막아 두면 그 기간 방송을 못 잡습니다.
//   2) 갑자기 잡힌 휴업일이나 "이 날은 방송 안 함"을 방송부가 그때그때 정합니다.
//
// 그래서 이 두 가지는 DB(app_settings)에 두고 화면에서 바꾸게 했습니다.
// classifyDate에 overrides로 넘어옵니다. 안 넘기면 예전과 똑같이 동작합니다.
//
// overrides = {
//   extraBroadcastRanges: [{ name, start, end }],  // 방학이어도 등교하는 기간
//   skipDays: { "2026-10-09": "한글날" },          // 이 날은 방송 없음
// }

const EMPTY_OVERRIDES = { extraBroadcastRanges: [], skipDays: {} };

export function normalizeOverrides(raw) {
  const src = raw && typeof raw === "object" ? raw : {};

  const ranges = (Array.isArray(src.extraBroadcastRanges) ? src.extraBroadcastRanges : [])
    .filter((r) => isDateString(r?.start) && isDateString(r?.end) && r.start <= r.end)
    .slice(0, 20)
    .map((r) => ({
      name: String(r.name || "등교 기간").slice(0, 40),
      start: r.start,
      end: r.end,
    }));

  const skipDays = {};
  const rawSkip = src.skipDays;
  if (Array.isArray(rawSkip)) {
    // 배열로 오면 사유 없이 날짜만 있는 것으로 봅니다.
    for (const d of rawSkip.slice(0, 400)) {
      if (isDateString(d)) skipDays[d] = "방송부 지정";
    }
  } else if (rawSkip && typeof rawSkip === "object") {
    for (const [d, reason] of Object.entries(rawSkip).slice(0, 400)) {
      if (isDateString(d)) skipDays[d] = String(reason || "방송부 지정").slice(0, 40);
    }
  }

  return { extraBroadcastRanges: ranges, skipDays };
}

function isDateString(v) {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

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
export function classifyDate(date, overrides = EMPTY_OVERRIDES) {
  if (!isDateString(date)) {
    return { broadcast: false, reason: "날짜 형식 오류", caution: null };
  }

  const ov = overrides || EMPTY_OVERRIDES;

  // 방송부가 "이 날은 방송 없음"으로 지정한 날. 학사일정보다 우선합니다 —
  // 갑자기 잡힌 휴업일은 연간 일정표에 없기 때문입니다.
  const skipped = ov.skipDays?.[date];
  if (skipped) return { broadcast: false, reason: skipped, caution: null, skipped: true };

  const closed = CLOSED_DAYS[date];
  if (closed) return { broadcast: false, reason: closed, caution: null };

  const day = weekdayOf(date);
  if (day === 0 || day === 6) {
    return { broadcast: false, reason: "주말", caution: null };
  }

  // 방학 중 등교 기간(겨울방학 방과후 등). 주말·공휴일은 위에서 이미 걸렀으므로
  // 여기 오는 건 평일뿐이고, 방학 판정을 덮어씁니다.
  const extra = (ov.extraBroadcastRanges || []).find((r) => inRange(date, r.start, r.end));
  if (extra) {
    return { broadcast: true, reason: null, caution: CAUTION_DAYS[date] || extra.name };
  }

  const term = TERMS.find((t) => inRange(date, t.start, t.end));
  if (!term) {
    const br = BREAKS.find((b) => inRange(date, b.start, b.end));
    return { broadcast: false, reason: br ? br.name : "학사일정 밖", caution: null };
  }

  return { broadcast: true, reason: null, caution: CAUTION_DAYS[date] || null };
}

/** 방송하는 날이면 true. 달력에서 빠르게 걸러낼 때 씁니다. */
export function isBroadcastDay(date, overrides) {
  return classifyDate(date, overrides).broadcast;
}

/** 하루 뒤 날짜. 시간대 영향을 받지 않도록 UTC 정오로 고정해서 더합니다. */
export function addDays(date, days) {
  const [y, m, d] = date.split("-").map(Number);
  const cursor = new Date(Date.UTC(y, m - 1, d, 12));
  cursor.setUTCDate(cursor.getUTCDate() + days);
  return cursor.toISOString().slice(0, 10);
}

/** date 이후(당일 포함) 처음 오는 방송일. 못 찾으면 null. */
export function nextBroadcastDay(date, overrides, limit = 400) {
  let cursor = date;
  for (let i = 0; i < limit; i += 1) {
    if (isBroadcastDay(cursor, overrides)) return cursor;
    cursor = addDays(cursor, 1);
  }
  return null;
}

/**
 * from부터 count개의 방송일을 순서대로 뽑습니다.
 * 일정 조정(곡을 한 칸씩 뒤로 미루기)에서 "다음에 놓을 자리" 목록으로 씁니다.
 */
export function broadcastDaysFrom(from, count, overrides, limit = 800) {
  const out = [];
  let cursor = from;
  for (let i = 0; i < limit && out.length < count; i += 1) {
    if (isBroadcastDay(cursor, overrides)) out.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return out;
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
