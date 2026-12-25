"use client";

import { addDays, fullDate } from "@/lib/dates";
import { nextBroadcastDay } from "@/lib/schoolCalendar";
import { groupBySong, songKey } from "@/lib/songKey";

export const PER_DAY = 2; // 하루에 트는 곡 수
export const STAFF = "방송부";

// 방송일이 지난 예정곡은 이미 나간 곡입니다. 예전에는 매일 "방송 완료"를 눌러야 했지만
// 실제로는 거의 누르지 않아서, 화면에서는 날짜만 보고 판단합니다. DB 값은 바꾸지 않습니다.
export function withPhase(requests, today) {
  return requests.map((r) =>
    r.status === "scheduled" && r.scheduled_date < today ? { ...r, status: "played" } : r
  );
}

// 하루에 나갈 곡들. 같은 곡을 여러 명이 신청했어도 한 곡이고, 처리할 때는 ids 전부를 바꿉니다.
export function songsByDate(rows) {
  const byDate = new Map();
  for (const r of rows) {
    if (!r.scheduled_date || !["scheduled", "played"].includes(r.status)) continue;
    if (!byDate.has(r.scheduled_date)) byDate.set(r.scheduled_date, new Map());
    const day = byDate.get(r.scheduled_date);
    const key = songKey(r.title, r.artist);
    if (day.has(key)) day.get(key).ids.push(r.id);
    else day.set(key, { ...r, ids: [r.id] });
  }
  return new Map([...byDate].map(([date, songs]) => [date, [...songs.values()]]));
}

// 날짜 없는 곡을 내일부터 빈 자리에 신청 순서대로 놓아 봅니다. 이미 정해진 곡은 건드리지 않습니다.
// 같은 곡이 앞으로 나갈 예정이면 그 날짜에 합칩니다. 두 번 틀지 않습니다.
export function planEmptySlots(groups, byDate, today, overrides) {
  const placed = [];
  const coming = new Map();
  for (const [date, songs] of byDate) {
    if (date > today) for (const s of songs) coming.set(songKey(s.title, s.artist), date);
  }
  let date = nextBroadcastDay(addDays(today, 1), overrides);
  let used = date ? (byDate.get(date) || []).length : 0;
  for (const group of groups) {
    const same = coming.get(songKey(group[0].title, group[0].artist));
    if (same) {
      placed.push({ group, date: same });
      continue;
    }
    while (date && used >= PER_DAY) {
      date = nextBroadcastDay(addDays(date, 1), overrides);
      used = date ? (byDate.get(date) || []).length : 0;
    }
    if (!date) continue;
    placed.push({ group, date });
    used += 1;
  }
  return { placed, left: groups.length - placed.length };
}

// 전체 곡 목록용. 같은 곡이라도 상태나 날짜가 다르면 따로 묶습니다.
// 합쳐 두면 반려된 신청 하나를 지우려다 편성된 신청까지 지우게 됩니다.
export function groupByState(rows) {
  const parts = new Map();
  for (const r of rows) {
    const key = `${r.status}|${r.scheduled_date || ""}`;
    if (!parts.has(key)) parts.set(key, []);
    parts.get(key).push(r);
  }
  return [...parts.values()].flatMap((part) => groupBySong(part));
}

export function requesters(group) {
  const ids = group.map((r) => r.student_id);
  if (ids.every((id) => id === STAFF)) return "방송부 등록";
  return ids.length > 2 ? `${ids[0]} 외 ${ids.length - 1}명` : ids.join(", ");
}

export function stateText(r) {
  switch (r.status) {
    case "pending":
      return "심사 전";
    case "approved":
      return "날짜 미정";
    case "scheduled":
      return `${fullDate(r.scheduled_date)} 예정`;
    case "played":
      return r.scheduled_date ? `${fullDate(r.scheduled_date)} 방송` : "방송함";
    default:
      return "반려";
  }
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "출처";
  }
}

// 이 곡을 승인하기 전에 봐야 할 것들.
function warningsFor(group, airedIndex, screening) {
  const r = group[0];
  const key = songKey(r.title, r.artist);
  const out = [];

  // AI 판정은 실제 자료를 찾아보고 낸 것(grounded)만 씁니다. 추측을 믿고 반려하면 학생만 손해입니다.
  const ai = screening?.get(key);
  if (ai?.grounded && ai.verdict !== "ok") {
    out.push({
      bad: ai.verdict === "block",
      label: ai.verdict === "block" ? "AI: 부적절" : "AI: 확인 권장",
      text: ai.reason || "AI가 확인을 권한 곡입니다.",
      sources: ai.sources,
    });
  }
  if (group.some((x) => x.needs_review)) {
    const why = [];
    if (group.some((x) => x.itunes_explicit)) why.push("음원 사이트에 19금으로 표시된 곡");
    if (group.some((x) => x.musixmatch_explicit)) why.push("가사 사이트에 19금으로 표시된 곡");
    const kw = group.find((x) => x.keyword_flag);
    if (kw) why.push(kw.keyword_flag_reason || "비속어 사전에 걸린 곡");
    out.push({ bad: true, label: "확인 필요", text: why.join(", ") || "직접 들어 보고 결정해 주세요." });
  }
  const other = airedIndex.get(key);
  if (other) {
    out.push({
      label: other.status === "played" ? "이미 튼 곡" : "이미 편성된 곡",
      text: other.scheduled_date
        ? `${fullDate(other.scheduled_date)}${other.status === "played" ? "에 틀었습니다." : "에 틀 예정입니다."}`
        : "전에 틀었던 곡입니다.",
    });
  }
  return out;
}

// 심사할 곡들. 먼저 신청한 곡이 앞에 옵니다.
export function reviewQueue(rows, screening) {
  const index = new Map();
  for (const r of rows) {
    if (r.status === "played" || r.status === "scheduled") index.set(songKey(r.title, r.artist), r);
  }
  return groupBySong(rows.filter((r) => r.status === "pending"))
    .sort((a, b) => (a[0].created_at < b[0].created_at ? -1 : 1))
    .map((group) => ({ id: group[0].id, group, warnings: warningsFor(group, index, screening) }));
}
