import { supabaseAdmin } from "./supabaseAdmin";

// 곡명 + 아티스트명 텍스트를 blocklist_keywords 테이블과 대조합니다.
// 가사 본문은 검사하지 않습니다 (저작권 문제로 저장하지 않으므로).
// 대소문자, 공백, 특수문자를 정규화한 뒤 부분 문자열 매칭합니다.

function normalize(text) {
  return text
    .toLowerCase()
    // 제로폭·양방향 제어문자를 먼저 지웁니다.
    // 이게 없으면 글자 사이에 보이지 않는 문자를 끼워 넣는 것만으로 사전을 통과합니다.
    .replace(/[\u200b-\u200d\ufeff\u202a-\u202e\u2066-\u2069]/g, "")
    // 유니코드 정규화: 전각/반각, 결합 문자 차이를 흡수합니다.
    .normalize("NFKC")
    .replace(/[\s\-_.,!?()[\]{}'"*~^`|\\/@#$%&+=:;<>]/g, "");
}

export async function checkKeywordBlocklist(title, artist) {
  const { data: keywords, error } = await supabaseAdmin
    .from("blocklist_keywords")
    .select("keyword");

  if (error) {
    // 예전에는 조회 실패를 "문제없음"으로 처리했습니다. 필터가 조용히 꺼지는 셈이라
    // 아침 전교 방송에 그대로 나갈 수 있었습니다.
    // 이제는 막지는 않되 "사람이 봐야 한다"고 표시합니다.
    console.error("비속어 사전 조회 실패:", error.message);
    return { flagged: true, reason: "사전 확인 실패 — 직접 확인 필요" };
  }

  const normalizedText = normalize(`${title} ${artist}`);

  for (const row of keywords) {
    const kw = normalize(row.keyword);
    if (kw && normalizedText.includes(kw)) {
      return { flagged: true, reason: row.keyword };
    }
  }

  return { flagged: false, reason: null };
}
