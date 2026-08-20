import crypto from "crypto";

// 서명·비교처럼 "틀리면 보안이 무너지는" 원시 연산만 모아둔 파일입니다.
// 다른 곳에서 직접 HMAC을 만들거나 ===로 비밀값을 비교하지 말고 여기 함수를 쓰세요.

// 비밀값 비교는 반드시 상수 시간이어야 합니다.
// JS의 ===는 첫 글자가 다르면 즉시 끝나므로, 응답 시간 차이로 한 글자씩 맞춰갈 수 있습니다.
// 길이가 다르면 timingSafeEqual이 예외를 던지므로 먼저 SHA-256으로 길이를 32바이트로 고정합니다.
export function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a ?? ""), "utf8").digest();
  const hb = crypto.createHash("sha256").update(String(b ?? ""), "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

function requireSecret() {
  const secret = process.env.SESSION_SECRET;
  // 비밀키가 없으면 서명이 예측 가능해지므로, 조용히 넘어가지 않고 즉시 실패시킵니다.
  // (fail-open은 인증에서 절대 하면 안 되는 선택입니다.)
  if (!secret || secret.length < 32) {
    throw new Error(
      "SESSION_SECRET 환경변수가 없거나 너무 짧습니다(32자 이상 필요). " +
        "`openssl rand -base64 48`로 만들어 Vercel 환경변수에 넣고 Redeploy 하세요."
    );
  }
  return secret;
}

function hmac(body) {
  return crypto.createHmac("sha256", requireSecret()).update(body).digest("base64url");
}

/**
 * 서명된 토큰을 만듭니다. 형식: <payload(base64url)>.<만료(ms)>.<서명>
 * payload는 암호화가 아니라 서명일 뿐이므로 비밀 정보를 담으면 안 됩니다.
 * (여기서는 학번/역할처럼 어차피 본인이 아는 값만 담습니다.)
 */
export function signToken(payload, ttlMs) {
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const exp = Date.now() + ttlMs;
  const body = `${data}.${exp}`;
  return `${body}.${hmac(body)}`;
}

/**
 * 토큰을 검증하고 payload를 돌려줍니다. 조금이라도 이상하면 null입니다.
 * 반환값이 null이 아니라는 것 = 서명이 우리 키로 만들어졌고 아직 만료되지 않았다는 뜻.
 */
export function verifyToken(token) {
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [data, exp, mac] = parts;

  let expected;
  try {
    expected = hmac(`${data}.${exp}`);
  } catch {
    // SESSION_SECRET 미설정. 검증 불가 = 통과시키지 않음.
    return null;
  }
  if (!safeEqual(mac, expected)) return null;

  const expiresAt = Number(exp);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return null;

  try {
    return JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// OTP·일회용 토큰처럼 "추측되면 안 되는 값"은 Math.random이 아니라 CSPRNG로 만듭니다.
export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

// 저장할 때 원문을 남기지 않기 위한 단방향 해시 (OTP 코드, 세션 ID 등).
export function sha256(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}
