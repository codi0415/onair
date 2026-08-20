import crypto from "crypto";
import { supabaseAdmin } from "./supabaseAdmin";
import { sha256, safeEqual } from "./crypto";

// 학교 메일로 6자리 코드를 보내 본인 확인을 합니다.
// "그 메일함을 열 수 있는 사람 = 본인"이라는 것이 이 방식의 신뢰 근거입니다.
//
// 저장 시 지키는 것:
//   - 코드 원문을 DB에 남기지 않습니다(해시만). DB가 새도 코드를 알 수 없습니다.
//   - 시도 횟수를 세서 6자리(100만 분의 1)를 무차별로 맞추지 못하게 합니다.
//   - 한 번 쓴 코드는 즉시 폐기합니다(재사용 금지).

const CODE_TTL_MS = 1000 * 60 * 10; // 10분
const MAX_ATTEMPTS = 5; // 코드 하나당 입력 시도 횟수

// Math.random()은 예측 가능합니다. 인증 코드는 반드시 CSPRNG로 만듭니다.
// 0~999999를 고르게 뽑기 위해 모듈로 편향이 없는 방식을 씁니다.
function generateCode() {
  const limit = 1_000_000;
  const max = Math.floor(0xffffffff / limit) * limit;
  let value;
  do {
    value = crypto.randomBytes(4).readUInt32BE(0);
  } while (value >= max);
  return String(value % limit).padStart(6, "0");
}

/**
 * 새 코드를 발급하고 DB에 해시로 저장합니다.
 * 같은 학번의 이전 미사용 코드는 무효화합니다(코드가 여러 개 살아 있으면 대입이 쉬워집니다).
 * @returns {Promise<string|null>} 메일로 보낼 코드 원문. 실패 시 null.
 */
export async function issueCode(studentId) {
  const code = generateCode();
  try {
    await supabaseAdmin.from("login_codes").delete().eq("student_id", studentId);
    const { error } = await supabaseAdmin.from("login_codes").insert({
      student_id: studentId,
      code_hash: sha256(code),
      expires_at: new Date(Date.now() + CODE_TTL_MS).toISOString(),
      attempts: 0,
    });
    if (error) throw new Error(error.message);
    return code;
  } catch (err) {
    console.error("로그인 코드 발급 실패:", err.message);
    return null;
  }
}

/**
 * 코드를 검증합니다.
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
export async function verifyCode(studentId, code) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
    return { ok: false, reason: "코드는 6자리 숫자입니다." };
  }

  try {
    const { data, error } = await supabaseAdmin
      .from("login_codes")
      .select("id, code_hash, expires_at, attempts")
      .eq("student_id", studentId)
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (!data) return { ok: false, reason: "코드를 먼저 요청해 주세요." };

    if (new Date(data.expires_at).getTime() < Date.now()) {
      await supabaseAdmin.from("login_codes").delete().eq("id", data.id);
      return { ok: false, reason: "코드가 만료되었습니다. 다시 요청해 주세요." };
    }

    if (data.attempts >= MAX_ATTEMPTS) {
      await supabaseAdmin.from("login_codes").delete().eq("id", data.id);
      return { ok: false, reason: "시도 횟수를 초과했습니다. 코드를 다시 요청해 주세요." };
    }

    // 틀렸을 때도 시도 횟수는 먼저 올려둡니다.
    // (검증 중 연결이 끊기는 식으로 카운트를 건너뛰지 못하게)
    await supabaseAdmin
      .from("login_codes")
      .update({ attempts: data.attempts + 1 })
      .eq("id", data.id);

    if (!safeEqual(sha256(code), data.code_hash)) {
      return { ok: false, reason: "코드가 올바르지 않습니다." };
    }

    // 성공 = 즉시 폐기. 같은 코드를 두 번 쓸 수 없습니다.
    await supabaseAdmin.from("login_codes").delete().eq("id", data.id);
    return { ok: true };
  } catch (err) {
    console.error("로그인 코드 검증 실패:", err.message);
    // 인증 경로는 확인 불가 시 통과시키지 않습니다.
    return { ok: false, reason: "지금 로그인 확인이 어렵습니다. 잠시 후 다시 시도해 주세요." };
  }
}
