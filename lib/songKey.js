// 같은 곡을 하나로 묶기 위한 키.
//
// 왜 필요한가:
//   서로 다른 학생이 같은 인기곡을 신청하면 지금까지는 방송부 화면에 별개 카드로 쌓였고,
//   방송부가 하나만 남기고 나머지를 손으로 반려해야 했습니다.
//   실제 운영 첫날 반려 27건 중 6건(22%)이 이 "중복 신청" 처리였습니다.
//   곡을 묶어서 한 번에 처리하면 이 작업이 통째로 사라집니다.
//
// 클라이언트(방송부 화면)와 서버(API) 양쪽에서 써야 해서, DB나 외부 API에
// 의존하지 않는 순수 함수만 둡니다. lib/search.js의 중복 제거 규칙과 같은 기준입니다.

function normalize(text) {
  return (text || "")
    .normalize("NFC")
    .toLowerCase()
    // 괄호 안 내용 제거: "FE!N (feat. Playboi Carti) [Mixed]" 와 "FE!N" 을 같은 곡으로 봅니다
    .replace(/[([][^)\]]*[)\]]/g, "")
    .replace(/[\s\-_.,!?'"`~/]/g, "");
}

export function songKey(title, artist) {
  return `${normalize(title)}::${normalize(artist)}`;
}

/**
 * 신청 목록을 같은 곡끼리 묶습니다.
 * 상태(status)까지 키에 넣는 이유: "전체" 탭처럼 여러 상태가 섞인 목록에서
 * 검토 대기인 신청과 이미 승인된 신청이 한 카드에 들어가면 어떤 버튼을 눌러야 할지 모호해집니다.
 *
 * @returns 각 그룹은 신청 배열이며, 대표값은 [0](가장 먼저 신청한 건)입니다.
 */
export function groupBySong(requests) {
  const map = new Map();
  for (const r of requests) {
    const key = `${songKey(r.title, r.artist)}::${r.status}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }
  // 그룹 안에서는 먼저 신청한 사람이 앞에 오도록 정렬합니다.
  for (const group of map.values()) {
    group.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  }
  return [...map.values()];
}

/**
 * 같은 곡이 여러 번 나오지 않게 하나만 남깁니다 (달력, 방송 예정곡 목록용).
 * 여러 학생이 신청한 곡을 다 승인해도 방송은 한 번만 나가므로 화면에도 한 번만 보여야 합니다.
 */
export function dedupeBySong(requests) {
  const seen = new Set();
  const out = [];
  for (const r of requests) {
    const key = songKey(r.title, r.artist);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

/**
 * 이미 방송된 곡을 곡 키로 찾아볼 수 있게 색인합니다.
 *
 * "이미 방송됨"의 기준을 status === 'played' 하나로 두지 않는 이유:
 *   운영 데이터를 보면 scheduled가 126건인데 played는 2건뿐입니다.
 *   방송부가 방송을 내보낸 뒤 상태를 바꾸는 일이 거의 없다는 뜻이라,
 *   played만 보면 대부분의 중복을 놓칩니다.
 *   그래서 "배정일이 오늘보다 이전인 scheduled"도 방송된 것으로 봅니다.
 *
 * @param {Array} requests 전체 신청 목록
 * @param {string} todayKey "YYYY-MM-DD" (호출부의 로컬 날짜 기준)
 * @returns {Map<string, {date: string|null, count: number}>} 곡 키 → 가장 최근 방송일
 */
export function buildBroadcastIndex(requests, todayKey) {
  const index = new Map();

  for (const r of requests) {
    const played = r.status === "played";
    const pastScheduled =
      r.status === "scheduled" && r.scheduled_date && r.scheduled_date < todayKey;
    if (!played && !pastScheduled) continue;

    const key = songKey(r.title, r.artist);
    const prev = index.get(key);
    // 같은 곡이 여러 번 방송됐으면 가장 최근 날짜를 남깁니다.
    const date = r.scheduled_date || null;
    if (!prev) {
      index.set(key, { date, count: 1 });
    } else {
      index.set(key, {
        date: !prev.date || (date && date > prev.date) ? date : prev.date,
        count: prev.count + 1,
      });
    }
  }

  return index;
}

/**
 * 아직 방송되지 않은 신청 묶음 중, 이미 방송된 곡과 겹치는 것만 골라냅니다.
 * 방송부가 "또 틀 뻔한" 곡을 미리 알아채도록 대시보드에 띄우는 용도입니다.
 */
export function findRebroadcasts(groups, broadcastIndex, todayKey) {
  return groups
    .filter((g) => {
      const r = g[0];
      // 이미 방송된 건 자신이므로 제외. 반려된 것도 다시 나갈 일이 없어 제외.
      if (r.status === "played" || r.status === "rejected") return false;
      // 배정일이 지난 scheduled도 "방송된 것"으로 색인에 들어가 있습니다.
      // 이걸 빼지 않으면 방송 기록 자신이 재방송 경고로 뜹니다.
      if (r.status === "scheduled" && r.scheduled_date && r.scheduled_date < todayKey) return false;
      return broadcastIndex.has(songKey(r.title, r.artist));
    })
    .map((g) => ({ group: g, info: broadcastIndex.get(songKey(g[0].title, g[0].artist)) }));
}
