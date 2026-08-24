// 외부에서 들어온 값을 DB/메일/화면에 넘기기 전에 형식을 확인하는 함수들입니다.
//
// 원칙: "허용할 것만 통과시킨다(allowlist)". 막을 것을 나열하는 방식(blocklist)은
// 항상 빠뜨린 것이 생깁니다.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

// 앨범아트/미리듣기 URL이 나올 수 있는 정상 출처만 허용합니다.
// 예전에는 http(s)이기만 하면 통과시켰는데, 그러면 신청 본문에 공격자 서버 주소를 넣어
// 방송부 대시보드가 그 이미지를 불러오게 만들 수 있었습니다
// (= 방송부원 IP·접속 시각이 공격자에게 기록되는 추적 픽셀).
//
// ⚠ 목록을 좁힐 때 앨범아트 호스트만 보고 정하면 안 됩니다.
//   Apple은 이미지와 오디오를 **다른 도메인**에서 서빙합니다:
//     앨범아트  → is1-ssl.mzstatic.com
//     미리듣기  → audio-ssl.itunes.apple.com   ← 이걸 빠뜨려서 미리듣기가 전부 죽었습니다
//   next.config.js의 CSP(img-src / media-src)와 항상 같이 맞춰야 합니다.
const ALLOWED_MEDIA_HOSTS = [
  /(^|\.)mzstatic\.com$/i, // Apple 앨범아트
  /(^|\.)itunes\.apple\.com$/i, // Apple 30초 미리듣기 오디오
  /(^|\.)dzcdn\.net$/i, // Deezer 앨범아트·미리듣기
];

const MAX_URL_LENGTH = 1024;

/**
 * @param {string} value
 * @param {{ restrictHost?: boolean }} opts
 *   restrictHost=false 는 방송부가 직접 등록하는 곡처럼 다른 출처가 필요한 경우에만 씁니다.
 *   그 경우에도 https 강제와 길이 제한은 그대로 적용되고, 최종 방어선은 CSP(next.config.js)입니다.
 * @returns {{ ok: true, value: string|null } | { ok: false, reason: string }}
 */
export function normalizeUrl(value, { restrictHost = true } = {}) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, reason: "URL이 너무 깁니다." };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "URL 형식이 올바르지 않습니다." };
  }

  // javascript:, data:, file: 등은 물론이고 평문 http도 막습니다.
  // (http 이미지는 HTTPS 페이지에서 어차피 차단되고, 중간자 공격에도 노출됩니다.)
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "https 주소만 사용할 수 있습니다." };
  }
  // 자격증명이 박힌 URL(https://user:pass@host)은 정상 경로에서 나올 이유가 없습니다.
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URL 형식이 올바르지 않습니다." };
  }

  if (restrictHost && !ALLOWED_MEDIA_HOSTS.some((re) => re.test(parsed.hostname))) {
    return { ok: false, reason: "허용되지 않은 이미지/음원 주소입니다." };
  }

  // 원문이 아니라 파싱 결과를 저장합니다(이상한 인코딩이 그대로 남지 않도록).
  return { ok: true, value: parsed.toString() };
}

// scheduled_date는 Postgres의 date 타입이라 "YYYY-MM-DD" 형태여야 합니다.
// 형식만 맞고 실제로 없는 날짜(2026-02-31 등)인 경우까지 걸러냅니다.
export function isDateString(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

/**
 * 사람이 입력한 짧은 텍스트(곡명, 아티스트, 반려 사유, 담당자)를 정리합니다.
 *
 * 제어문자를 지우는 이유:
 *   - 개행이 메일 제목에 들어가면 클라이언트마다 표시가 깨집니다.
 *   - 유니코드 양방향 제어문자(U+202A~U+202E, U+2066~U+2069)는 화면에 보이는 글자 순서를
 *     실제 저장값과 다르게 만들 수 있습니다("트로이 소스"). 방송부가 검토한 문구와
 *     실제로 방송/메일에 나가는 문구가 달라지면 검토 자체가 무의미해집니다.
 *   - 제로폭 문자(U+200B~U+200D, U+FEFF)는 비속어 필터를 글자 사이에 끼워 넣어 우회하는 데 쓰입니다.
 *
 * @returns {{ ok: true, value: string } | { ok: false, reason: string }}
 */
export function cleanText(value, { label = "값", max = 200, required = true } = {}) {
  if (value === undefined || value === null) {
    if (required) return { ok: false, reason: `${label}을(를) 입력해 주세요.` };
    return { ok: true, value: null };
  }
  if (typeof value !== "string") {
    return { ok: false, reason: `${label} 형식이 올바르지 않습니다.` };
  }

  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ") // 제어문자 → 공백
    .replace(/[\u200b-\u200d\ufeff]/g, "") // 제로폭 문자 제거
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "") // 양방향 제어문자 제거
    .replace(/\s+/g, " ") // 연속 공백 정리
    .trim();

  if (required && !cleaned) return { ok: false, reason: `${label}을(를) 입력해 주세요.` };
  if (cleaned.length > max) {
    return { ok: false, reason: `${label}은(는) ${max}자 이내로 입력해 주세요.` };
  }
  return { ok: true, value: cleaned || null };
}

// 검색어/트랙 ID처럼 짧은 식별자성 문자열.
export function isShortString(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}
