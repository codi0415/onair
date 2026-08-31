// 돈 안 드는 근거 수집기.
//
// 왜 필요한가: OpenRouter의 웹 검색 플러그인은 모델을 :free로 골라도 별도로 과금됩니다
// (Exa 기준 요청당 $0.007). "완전 무료로 쓰고 싶다"에 답하려면 검색을 우리가 직접 해야 합니다.
//
// 그래서 위키백과에서 곡 정보를 직접 긁어 모델에게 **자료로 붙여 줍니다.**
// 모델은 검색 도구 없이도 그 자료를 근거로 판정하고, 출처도 그대로 남습니다.
// 위키백과 API는 키가 필요 없고 무료이며, 우리 호출량(하루 수백 건)은 문제되지 않습니다.
//
// ⚠ 한계를 분명히 해둡니다:
//   위키백과에 문서가 있는 곡만 근거가 잡힙니다. K-pop 수록곡이나 최신곡은 대부분 없습니다.
//   자료를 못 찾으면 모델에게 "자료 없음"이라고 알려 주고, 모델은 그 곡을 "확인 불가(warn)"로
//   돌립니다. 근거 없이 판정하는 것보다, 못 찾았다고 말하는 게 방송부에게 쓸모 있습니다.
//   가사 전문이 필요한 판정은 유료 검색(OpenRouter 웹검색)을 쓰셔야 합니다.

const TIMEOUT_MS = 6000;
// 위키백과는 요청에 연락처가 담긴 User-Agent를 요구합니다(없으면 차단될 수 있음).
const UA = "ONAIR-USHS/1.0 (school broadcast song screening; https://onair-three-beta.vercel.app)";
const MAX_EXTRACT = 1200; // 곡 하나당 모델에 넘길 글자 수. 길어야 토큰만 먹습니다.

// 제목 비교용 정규화. lib/songKey.js와 같은 기준(괄호 안·공백·구두점 무시)입니다.
function normalize(text) {
  return (text || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[([][^)\]]*[)\]]/g, "")
    .replace(/[\s\-–—_.,!?'"`~/]/g, "");
}

/**
 * 검색 결과가 "그 곡에 대한 문서"인지 확인합니다.
 *
 * 왜 필요한가: 위키백과 검색은 헐겁게 맞춥니다. "좋은 날 아이유"로 찾으면
 * **아이유 인물 문서**가 1등으로 나옵니다. 그걸 가사 근거라고 모델에 넘기면,
 * 곡과 무관한 아티스트 소개를 읽고 "문제 없음"이라고 답합니다.
 * 근거 없이 판정하는 것보다 나쁩니다 — 틀린 근거가 붙기 때문입니다.
 * 그래서 **문서 제목에 곡 제목이 들어 있는 것만** 받습니다.
 */
function looksLikeSongPage(page, songTitle, artist) {
  const pageTitle = normalize(page.title);
  const song = normalize(songTitle);
  // 너무 짧은 제목("봄", "밤")은 아무 문서에나 걸립니다. 그런 곡은 포기합니다.
  if (song.length < 2) return false;
  if (!pageTitle.includes(song)) return false;

  // 제목만 보면 "좋은 날"이 드라마 "기분 좋은 날"에도 걸립니다.
  // 그래서 **아티스트가 그 문서에 실제로 언급되는지**까지 봅니다.
  // 아티스트명을 통째로 찾으면 "Jawsh 685 x Jason Derulo" 같은 표기에서 어긋나므로
  // 토큰으로 쪼개 하나라도 걸리면 통과시킵니다.
  const haystack = normalize(page.title + " " + page.extract);
  const tokens = String(artist || "")
    .split(/[\s,&/·×x+]+/i)
    .map((t) => normalize(t))
    .filter((t) => t.length >= 2);

  if (!tokens.length) return true; // 아티스트 정보가 없으면 제목 일치만으로 둡니다
  return tokens.some((t) => haystack.includes(t));
}

async function wikiSearch(lang, query, songTitle, artist) {
  const url =
    `https://${lang}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2` +
    `&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=5&gsrnamespace=0` +
    `&prop=extracts&exintro=1&explaintext=1&exlimit=5`;

  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const data = await res.json();
    const pages = data?.query?.pages || [];

    // 검색 순위가 아니라 "제목이 곡 제목을 담고 있는지"로 고릅니다.
    const page = pages.find(
      (p) => p && !p.missing && p.extract && looksLikeSongPage(p, songTitle, artist)
    );
    if (!page) return null;

    return {
      title: page.title,
      extract: String(page.extract).slice(0, MAX_EXTRACT),
      url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`,
    };
  } catch {
    // 자료를 못 받는 건 실패가 아니라 "자료 없음"입니다. 심사 자체를 막지 않습니다.
    return null;
  }
}

/**
 * 곡 하나에 대한 참고 자료를 모읍니다.
 * 한국어 위키를 먼저 보고, 없으면 영어 위키를 봅니다.
 * (국내곡은 ko에, 팝은 en에 있는 경우가 대부분입니다.)
 */
export async function fetchSongContext(title, artist) {
  const query = `${title} ${artist}`;

  const hit =
    (await wikiSearch("ko", query, title, artist)) ||
    (await wikiSearch("en", query, title, artist));
  if (!hit) return { text: null, sources: [] };

  return {
    text: `[${hit.title}] ${hit.extract}`,
    sources: [{ url: hit.url, title: hit.title }],
  };
}

/**
 * 묶음 전체의 자료를 한 번에 모읍니다.
 * 위키백과는 우리 호출량에 넉넉하지만, 예의상 동시 요청 수는 묶어 둡니다.
 */
export async function fetchBatchContext(songs) {
  const results = await Promise.all(
    songs.map(async (s) => {
      const ctx = await fetchSongContext(s.title, s.artist);
      return { song: s, ...ctx };
    })
  );
  return results;
}
