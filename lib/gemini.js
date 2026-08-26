// Gemini로 신청곡을 미리 훑어보는 심사기.
//
// 왜 필요한가: 기존 자동 필터 3종(iTunes explicit / Musixmatch / 자체 사전)은
// **메타데이터와 제목 문자열**만 봅니다. 국내 음원은 explicit 마킹이 잘 안 붙고,
// 제목만 봐서는 가사 내용을 알 수 없어서 결국 방송부가 한 곡씩 들어 보고 있었습니다.
// Gemini는 곡을 "알고 있는" 모델이라, 제목+아티스트만으로 아침 방송에 부적절한 곡을
// 미리 걸러 줄 수 있습니다. 최종 판단은 여전히 사람이 합니다 — 이건 정렬용 신호입니다.
//
// ── 무료 한도 안에서 쓰기 위한 설계 ──────────────────────────────────────────
// 1. **곡당 딱 한 번만** 부릅니다. 판정 결과는 song_screenings에 곡 키로 저장되고,
//    같은 곡을 100명이 신청해도 API 호출은 0번 늘어납니다.
// 2. **한 번에 20곡씩 묶어서** 보냅니다. 곡마다 부르면 지시문(≈250토큰)이 매번 실리는데,
//    묶으면 그 비용이 20곡에 나눠집니다. 곡당 실질 입력이 ~15토큰까지 내려갑니다.
// 3. **출력을 최대한 짧게** 받습니다. 스키마를 i/v/r 세 글자 키로 고정하고 사유는 한 줄만.
// 4. **thinking_level을 low로** 낮춥니다. 생각 토큰도 과금·한도 대상입니다.
//    제목만 보고 하는 분류라 깊게 생각할 게 없습니다.
// 실측 기준 174곡 = 9번 호출 정도로, 하루 한도의 1%도 쓰지 않습니다.
//
// 키(GEMINI_API_KEY)가 없으면 기능 전체가 조용히 꺼집니다. 메일과 같은 방식입니다.

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const DEFAULT_MODEL = "gemini-3.5-flash-lite"; // lite 계열이 분류 작업에 가장 싸고 빠릅니다
const BATCH_SIZE = 20;
const TIMEOUT_MS = 20000;

export function geminiEnabled() {
  return Boolean(process.env.GEMINI_API_KEY);
}

// 방송부가 실제로 쓰는 반려 사유("아침 방송 분위기와 맞지 않습니다",
// "가사에 부적절한 표현이 있습니다")를 그대로 판정 기준으로 옮겼습니다.
const INSTRUCTION = `너는 한국 고등학교 아침 기상방송(등교 시간에 전교생에게 틀어주는 노래)의 선곡 검토를 돕는다.
각 곡에 대해 제목과 아티스트로 곡을 특정하고, 그 곡의 가사와 분위기를 근거로 판정하라.

판정값(v):
- "ok": 아침 방송에 틀어도 문제없다.
- "warn": 애매하다. 사람이 확인하는 게 좋다. (선정적/폭력적 암시, 지나치게 어둡거나 처지는 분위기, 논란 있는 아티스트 등)
- "block": 아침 방송에 부적절하다. (욕설·비속어, 노골적인 성적 표현, 마약·범죄 미화, 혐오 표현)

사유(r)는 한국어로 25자 이내. v가 "ok"면 빈 문자열.
곡을 특정할 수 없으면 v는 "warn", r은 "곡 확인 불가".
반드시 입력한 곡 수만큼, 입력 순서의 i 값을 그대로 붙여서 답하라.`;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          i: { type: "integer" },
          v: { type: "string", enum: ["ok", "warn", "block"] },
          r: { type: "string" },
        },
        required: ["i", "v", "r"],
      },
    },
  },
  required: ["results"],
};

// 상태 코드별 대처법. 여기서 갈리는 건 "코드를 고쳐야 하는지"가 아니라
// "구글 쪽에서 무엇을 해야 하는지"라, 화면에 그대로 띄웁니다.
function statusHint(status) {
  if (status === 403) {
    return "이 API 키가 속한 Google 프로젝트가 Gemini API 사용을 거부당한 상태입니다. 키 문제가 아니라 계정/프로젝트 권한 문제라 코드로는 풀 수 없습니다. 학교 계정(@ushs.hs.kr 같은 Workspace 계정)으로 만든 키라면 개인 Google 계정으로 새 키를 발급해 보세요.";
  }
  if (status === 404) {
    return "모델 이름을 찾을 수 없습니다. 환경변수 GEMINI_MODEL로 다른 모델(예: gemini-2.5-flash-lite)을 지정해 보세요.";
  }
  if (status === 401 || status === 400) {
    return "API 키가 올바르지 않거나 요청이 거부되었습니다. 키를 다시 확인해 주세요.";
  }
  if (status === 429) {
    return "무료 사용 한도를 넘었습니다. 잠시 후 다시 눌러 주세요. 이미 심사한 곡은 다시 부르지 않습니다.";
  }
  if (status >= 500) {
    return "Gemini 쪽 일시적 오류입니다. 잠시 후 다시 시도해 주세요.";
  }
  return null;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function callGemini(songs) {
  const lines = songs.map((s, i) => `${i + 1}. ${s.title} — ${s.artist}`).join("\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "x-goog-api-key": process.env.GEMINI_API_KEY,
        "Content-Type": "application/json",
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: process.env.GEMINI_MODEL || DEFAULT_MODEL,
        input: `${INSTRUCTION}\n\n곡 목록:\n${lines}`,
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: RESPONSE_SCHEMA,
        },
        generation_config: {
          // 분류라 매번 같은 답이 나오는 게 낫습니다.
          temperature: 0,
          thinking_level: "low",
        },
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const hint = statusHint(res.status);
      // 429는 한도 초과입니다. 호출부가 "오늘은 여기까지"로 처리할 수 있게 구분해 올립니다.
      return {
        ok: false,
        rateLimited: res.status === 429,
        status: res.status,
        // 원문을 남기되 앞에 사람이 읽을 수 있는 해석을 붙입니다.
        // 상태 코드만 보고 "키를 다시 만들어야 하는지, 기다리면 되는지"를 알 수 있어야 합니다.
        error: hint ? `${hint}\n(Gemini ${res.status}: ${body.slice(0, 300)})` : `Gemini ${res.status}: ${body.slice(0, 500)}`,
      };
    }

    const data = await res.json();
    // 응답 경로: steps[].content[].text 중 model_output 단계의 텍스트.
    // 단계 구성은 모델·기능에 따라 늘어날 수 있으므로 첫 text 블록을 찾아 씁니다.
    const text = (data.steps || [])
      .flatMap((step) => step.content || [])
      .find((c) => c?.type === "text" && typeof c.text === "string")?.text;

    if (!text) return { ok: false, error: "Gemini 응답에 텍스트가 없습니다." };

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, error: "Gemini 응답을 JSON으로 읽지 못했습니다." };
    }

    return {
      ok: true,
      results: Array.isArray(parsed.results) ? parsed.results : [],
      usage: data.usage?.total_tokens ?? null,
    };
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "Gemini 응답 시간 초과" : String(e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 곡 목록을 심사합니다. 호출자가 이미 "아직 심사 안 된 곡"만 골라서 넘겨야 합니다.
 * @param {{key: string, title: string, artist: string}[]} songs
 * @returns {Promise<{verdicts: Array, errors: string[], calls: number, tokens: number, rateLimited: boolean}>}
 */
export async function screenSongs(songs) {
  if (!geminiEnabled()) {
    return { verdicts: [], errors: ["GEMINI_API_KEY가 설정되지 않았습니다."], calls: 0, tokens: 0, rateLimited: false };
  }

  const verdicts = [];
  const errors = [];
  let calls = 0;
  let tokens = 0;
  let rateLimited = false;

  // 배치를 순서대로 돌립니다. 병렬로 던지면 분당 한도(RPM)에 쉽게 걸립니다.
  for (const batch of chunk(songs, BATCH_SIZE)) {
    const out = await callGemini(batch);
    calls += 1;

    if (!out.ok) {
      errors.push(out.error);
      if (out.rateLimited) {
        // 한도에 걸리면 남은 배치는 다음 기회로 미룹니다. 계속 두드려도 다 실패합니다.
        rateLimited = true;
        break;
      }
      continue;
    }

    tokens += out.usage || 0;

    for (const r of out.results) {
      const song = batch[Number(r.i) - 1];
      if (!song) continue; // 모델이 없는 번호를 지어냈으면 버립니다
      const verdict = ["ok", "warn", "block"].includes(r.v) ? r.v : "warn";
      verdicts.push({
        key: song.key,
        title: song.title,
        artist: song.artist,
        verdict,
        reason: String(r.r || "").slice(0, 60),
      });
    }
  }

  return { verdicts, errors, calls, tokens, rateLimited };
}

export const GEMINI_BATCH_SIZE = BATCH_SIZE;
export function geminiModel() {
  return process.env.GEMINI_MODEL || DEFAULT_MODEL;
}


/**
 * 연결 진단. 곡 한 개로 실제 호출을 한 번 해 보고, 나간 요청과 받은 응답을 그대로 돌려줍니다.
 *
 * 왜 따로 두나: 심사 실패는 "키가 없다 / 모델 이름이 다르다 / 요청 형식이 바뀌었다 /
 * 한도 초과"가 전부 같은 문구로 뭉뚱그려져 보입니다. 원인을 가르려면 상태 코드와
 * 응답 본문 원문이 필요한데, 평소 화면에 그걸 다 띄우면 방송부에게는 소음입니다.
 */
export async function diagnose() {
  if (!geminiEnabled()) {
    return { ok: false, reason: "GEMINI_API_KEY가 설정되지 않았습니다." };
  }

  const model = geminiModel();
  const sample = [{ key: "t", title: "Dance The Night Away", artist: "TWICE" }];
  const out = await callGemini(sample);

  return {
    ok: out.ok,
    endpoint: ENDPOINT,
    model,
    status: out.status ?? (out.ok ? 200 : null),
    error: out.error || null,
    results: out.ok ? out.results : null,
    usage: out.usage ?? null,
  };
}
