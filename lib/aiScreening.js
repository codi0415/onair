// OpenRouter로 신청곡을 미리 훑어보는 심사기.
//
// 왜 필요한가: 기존 자동 필터 3종(iTunes explicit / Musixmatch / 자체 사전)은
// **메타데이터와 제목 문자열**만 봅니다. 국내 음원은 explicit 마킹이 잘 안 붙고,
// 제목만 봐서는 가사 내용을 알 수 없어서 결국 방송부가 한 곡씩 들어 보고 있었습니다.
//
// ── 추측이 아니라 자료로 ────────────────────────────────────────────────────
// 제목+아티스트만 던져 주고 "아는 곡인지"에 기대면 그건 결국 추측입니다.
// 모르는 곡에 그럴듯한 사유가 붙는 일이 실제로 있었습니다.
// 그래서 곡마다 **자료를 붙여** 판정하게 하고, 무엇을 보고 판단했는지(출처 URL)를 남깁니다.
//
// 자료를 어디서 가져오는지는 방송부가 고릅니다(groundingSource):
//   "free" — 우리가 위키백과에서 직접 가져옵니다(lib/freeGrounding.js). **돈이 안 듭니다.**
//            대신 위키 문서가 있는 곡만 잡히고, 없으면 "확인 불가"로 나옵니다.
//   "web"  — OpenRouter 웹 검색 플러그인. 가사 페이지까지 닿아 가장 정확하지만,
//            모델을 :free로 골라도 **검색은 따로 과금됩니다**(요청당 $0.007).
//   "off"  — 자료 없이 모델의 기억에만 기댑니다.
//
// ── Gemini에서 OpenRouter로 옮긴 이유 ────────────────────────────────────────
// Gemini 무료 등급은 분당 15회 · 하루 1,000회로 묶여 있어서, 200곡을 한 번에
// 돌리면 그대로 429가 났습니다. OpenRouter는 한 키로 여러 공급자의 모델을 쓰고
// 크레딧을 충전한 만큼 한도가 열려서, 밀린 곡을 한 번에 처리할 수 있습니다.
// 대신 **검색은 공짜가 아닙니다** — Exa 기준 요청당 $0.007(결과 10개 포함).
// 그래서 요청 수를 줄이는 게 곧 비용이라, 아래 묶음(batchSize) 설계가 그대로 유효합니다.
//
// ── 호출 수를 줄이기 위한 설계 ──────────────────────────────────────────────
// 1. **곡당 딱 한 번만** 부릅니다. 판정 결과는 song_screenings에 곡 키로 저장되고,
//    같은 곡을 100명이 신청해도 API 호출은 0번 늘어납니다.
// 2. **여러 곡을 한 요청에 묶습니다.** 검색 과금이 요청 단위라 묶을수록 쌉니다.
//    묶으면 출처가 어느 곡 것인지 섞이는 게 문제인데, 모델이 곡마다 출처 URL을
//    달아서 답하게 하고 그 URL을 응답의 실제 인용 목록과 대조해 걸러냅니다.
// 3. 요청을 분당 한도에 맞춰 **일정 간격으로 흘려보냅니다**(pacer).
//    한꺼번에 던지고 429를 맞은 뒤 재시도하는 것보다, 애초에 안 맞는 게 빠릅니다.
//
// 키(OPENROUTER_API_KEY)가 없으면 기능 전체가 조용히 꺼집니다. 메일과 같은 방식입니다.

import { DEFAULT_AI_SETTINGS, normalizeAiSettings } from "./aiSettings";
import { fetchBatchContext } from "./freeGrounding";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const MODELS_ENDPOINT = "https://openrouter.ai/api/v1/models";
const TIMEOUT_MS = 60000; // 검색 왕복이 끼므로 넉넉하게
// 동시에 떠 있을 수 있는 요청 수의 상한. 실제 속도는 pacer(rpm)가 정하고,
// 이건 응답이 느릴 때 무한정 쌓이지 않게 막는 안전장치입니다.
const MAX_IN_FLIGHT = 4;

export function aiEnabled() {
  return Boolean(process.env.OPENROUTER_API_KEY);
}

export function aiModel(settings) {
  // 환경변수가 있으면 그게 우선입니다(급할 때 화면 없이 갈아끼우는 탈출구).
  return process.env.OPENROUTER_MODEL || settings?.model || DEFAULT_AI_SETTINGS.model;
}

// OpenRouter가 순위표에 앱 이름을 띄울 때 쓰는 헤더입니다. 없어도 동작합니다.
function referrerHeaders() {
  const app = process.env.APP_URL || "https://onair-three-beta.vercel.app";
  return { "HTTP-Referer": app, "X-Title": "ON AIR USHS" };
}

// 방송부가 실제로 쓰는 반려 사유("아침 방송 분위기와 맞지 않습니다",
// "가사에 부적절한 표현이 있습니다")를 그대로 판정 기준으로 옮겼습니다.
const CRITERIA = `판정값(v):
- "ok": 아침 방송에 틀어도 문제없다.
- "warn": 애매하다. 사람이 확인하는 게 좋다. (선정적/폭력적 암시, 지나치게 어둡거나 처지는 분위기, 논란 있는 아티스트 등)
- "block": 아침 방송에 부적절하다. (욕설·비속어, 노골적인 성적 표현, 마약·범죄 미화, 혐오 표현)

사유(r)는 한국어로 25자 이내. v가 "ok"면 빈 문자열.
반드시 입력한 곡 수만큼, 입력 순서의 i 값을 그대로 붙여서 답하라.`;

function instructionFor(source) {
  const head = `너는 한국 고등학교 아침 기상방송(등교 시간에 전교생에게 틀어주는 노래)의 선곡 검토를 돕는다.`;

  // 자료를 우리가 위키백과에서 가져와 함께 넘기는 모드.
  // 모델에게 검색 도구가 없으므로, 붙여 준 자료 밖으로 나가지 말라고 못박습니다.
  if (source === "free") {
    return `${head}

**각 곡 아래에 참고 자료가 붙어 있다. 그 자료를 근거로 판정하라.**
자료에 없는 내용을 지어내지 마라. 기억에 의존한 추측도 하지 마라.
"자료 없음"이라고 적힌 곡은 v를 "warn", r을 "참고 자료 없음"으로 하라.

${CRITERIA}

답은 아래 형태의 JSON 객체 하나만 출력하라. 설명도, 코드펜스도 붙이지 마라.
{"results":[{"i":1,"v":"ok","r":""}]}`;
  }

  if (source === "off") {
    // 검색을 끈 모드. 싸고 빠르지만 근거가 없다는 걸 지시문에도 박아 둡니다.
    return `${head}
각 곡에 대해 제목과 아티스트로 곡을 특정하고, 그 곡의 가사와 분위기를 근거로 판정하라.
곡을 특정할 수 없으면 v는 "warn", r은 "곡 확인 불가".

${CRITERIA}

답은 아래 형태의 JSON 객체 하나만 출력하라. 설명도, 코드펜스도 붙이지 마라.
{"results":[{"i":1,"v":"ok","r":""}]}`;
  }

  return `${head}

**아래 곡들은 웹 검색 결과가 함께 주어진다. 그 검색 결과를 근거로 판정하라.**
기억에 의존해 추측하지 마라. 검색 결과에서 확인되지 않은 내용을 사유로 쓰지 마라.
검색 결과로도 곡을 특정할 수 없으면 v는 "warn", r은 "검색으로 곡 확인 불가".

${CRITERIA}

곡마다 그 판정의 근거가 된 페이지 주소를 s 배열에 1~2개 넣어라.
s에는 **검색 결과에 실제로 나온 주소만** 넣어라. 지어내지 마라. 없으면 빈 배열.

답은 아래 형태의 JSON 객체 하나만 출력하라. 설명도, 코드펜스도 붙이지 마라.
{"results":[{"i":1,"v":"ok","r":"","s":["https://..."]}]}`;
}

// 상태 코드별 대처법. 여기서 갈리는 건 "코드를 고쳐야 하는지"가 아니라
// "OpenRouter 쪽에서 무엇을 해야 하는지"라, 화면에 그대로 띄웁니다.
function statusHint(status) {
  if (status === 401) {
    return "API 키가 올바르지 않습니다. openrouter.ai/keys 에서 키를 다시 확인해 주세요.";
  }
  if (status === 402) {
    return "OpenRouter 크레딧이 부족합니다. openrouter.ai/credits 에서 충전하거나, AI 자동심사 탭에서 '검색해서 판단'을 꺼서 검색 과금(요청당 약 $0.007)을 멈춰 주세요.";
  }
  if (status === 403) {
    return "이 모델에 접근할 수 없습니다. 유료 모델이거나 지역 제한이 있을 수 있습니다. 다른 모델로 바꿔 보세요.";
  }
  if (status === 404) {
    return "모델 이름을 찾을 수 없습니다. AI 자동심사 탭의 '모델 목록 불러오기'로 실제 있는 이름을 골라 주세요.";
  }
  if (status === 429) {
    return "요청이 너무 잦습니다. AI 자동심사 탭에서 '분당 요청 수'를 낮추거나 '한 요청당 곡 수'를 늘리면 같은 곡을 더 적은 요청으로 처리합니다. (무료(:free) 모델은 분당·하루 한도가 특히 낮습니다.)";
  }
  if (status === 502 || status === 503) {
    return "선택한 모델의 공급자가 응답하지 않습니다. 잠시 후 다시 시도하거나 다른 모델로 바꿔 주세요.";
  }
  if (status >= 500) {
    return "OpenRouter 쪽 일시적 오류입니다. 잠시 후 다시 시도해 주세요.";
  }
  return null;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 웹 검색을 켜면 구조화 출력(json_schema)을 함께 받을 수 있는지가 모델마다 다릅니다.
// 스키마를 걸었다가 거부당하면 심사 기능 전체가 400으로 죽으므로, 지시문으로 형식을 정하고
// 여기서 너그럽게 읽습니다. 어느 모델이든 동작한다는 게 이 선택의 이유입니다.
//
// ⚠ 여기가 만만치 않은 이유: 무료 모델 중에는 **생각 과정을 본문에 그대로 쓰는** 것들이
// 있습니다(z-ai/glm 계열 등). "Here's a thinking process: 1. Analyze… {"results":[…]}"
// 처럼 나오는데, 예전처럼 첫 `{`부터 마지막 `}`까지 잘라내면 지시문에 있던 예시 JSON과
// 진짜 답이 한 덩어리로 묶여 파싱이 깨집니다.
// 그래서 **균형 잡힌 중괄호 덩어리를 전부 찾아** 하나씩 파싱해 보고,
// results 배열을 가진 것을 고릅니다. 뒤에서부터 봅니다 — 생각 뒤에 오는 게 최종 답입니다.

// 문자열 안의 중괄호·이스케이프를 건너뛰며 균형 잡힌 { … } 덩어리를 모읍니다.
function balancedObjects(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < text.length; j += 1) {
      const c = text[j];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (c === "\\") {
        escaped = true;
        continue;
      }
      if (c === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) {
          out.push(text.slice(i, j + 1));
          i = j;
          break;
        }
      }
    }
  }
  return out;
}

function tryParse(raw) {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function extractJson(text) {
  if (!text) return null;

  // <think>…</think> 로 감싸 오는 모델은 그 블록을 통째로 버립니다.
  const body = String(text)
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, "");

  const candidates = [];
  for (const m of body.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)) candidates.push(m[1]);
  candidates.push(...balancedObjects(body));

  // 뒤에서부터 훑습니다. 생각을 늘어놓은 뒤 마지막에 답을 내놓는 모델이 많습니다.
  let loose = null;
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const parsed = tryParse(candidates[i].trim());
    if (!parsed) continue;
    if (Array.isArray(parsed.results)) return parsed;
    if (!loose) loose = parsed;
  }
  return loose;
}

/**
 * 응답에서 모델이 실제로 본 출처를 긁어냅니다.
 * OpenRouter는 웹 검색 결과를 message.annotations[].url_citation 으로 돌려줍니다.
 */
function extractGrounding(data) {
  const message = data?.choices?.[0]?.message;
  const cited = new Map(); // url → title

  for (const a of message?.annotations || []) {
    const cite = a?.url_citation || (a?.type === "url_citation" ? a : null);
    if (!cite?.url || cited.has(cite.url)) continue;
    cited.set(cite.url, String(cite.title || "").slice(0, 120));
  }

  return { cited };
}

function normalizeUrl(u) {
  try {
    const parsed = new URL(String(u));
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * 모델이 곡별로 적어 낸 출처를, 응답의 실제 인용 목록과 대조해 걸러냅니다.
 *
 * 왜 대조하나: 모델이 URL을 지어낼 수 있습니다. 근거라고 띄운 링크가 404면
 * 오히려 신뢰를 깎아먹습니다. 검색 결과에 실제로 있던 주소만 남깁니다.
 */
function resolveSources(modelUrls, grounding) {
  const urls = (Array.isArray(modelUrls) ? modelUrls : [])
    .map(normalizeUrl)
    .filter(Boolean)
    .slice(0, 4);

  if (grounding.cited.size === 0) return [];

  if (urls.length) {
    const verified = urls.filter((u) => grounding.cited.has(u));
    if (verified.length) {
      return verified.map((u) => ({ url: u.slice(0, 400), title: grounding.cited.get(u) || "" }));
    }
  }

  // 모델이 주소를 안 적었거나 적은 게 인용 목록에 없으면 인용 목록 쪽을 씁니다.
  // (곡별 귀속은 잃지만 "실제로 검색된 자료"라는 건 확실합니다.)
  return [...grounding.cited.entries()]
    .slice(0, 2)
    .map(([url, title]) => ({ url: url.slice(0, 400), title }));
}

async function callModel(songs, settings, { strict = false } = {}) {
  const source = settings.groundingSource;

  // "free" 모드: 위키백과에서 곡 정보를 직접 가져와 자료로 붙입니다.
  // 유료 검색 플러그인을 안 써서 돈이 들지 않고, 출처도 그대로 남습니다.
  let freeContext = null;
  if (source === "free") {
    freeContext = await fetchBatchContext(songs);
  }

  const lines = songs
    .map((s, i) => {
      const head = `${i + 1}. ${s.title} — ${s.artist}`;
      if (!freeContext) return head;
      const ctx = freeContext[i];
      return `${head}\n   참고 자료: ${ctx?.text || "자료 없음"}`;
    })
    .join("\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    // 예비 모델이 있으면 model 대신 models 배열을 보냅니다.
    // 첫 모델이 한도에 걸리거나 공급자가 죽으면 OpenRouter가 순서대로 넘어갑니다 —
    // 무료 모델은 하루 한도가 낮아서 이게 있어야 중간에 멈추지 않습니다.
    const primary = aiModel(settings);
    const chain = [primary, ...(settings.fallbackModels || [])].filter(
      (m, i, arr) => m && arr.indexOf(m) === i
    );

    const body = {
      ...(chain.length > 1 ? { models: chain } : { model: primary }),
      messages: [
        { role: "system", content: instructionFor(source) },
        { role: "user", content: `곡 목록:\n${lines}` },
      ],
      // 분류라 매번 같은 답이 나오는 게 낫습니다.
      temperature: 0,
      // 생각 과정을 응답에 담지 말라고 알려 줍니다. 이걸 지키는 모델은 본문이 JSON만 남습니다.
      // (안 지키는 모델도 있어서 extractJson이 뒤에서 한 번 더 걸러 냅니다.)
      reasoning: { exclude: true },
      max_tokens: 200 + songs.length * 120,
    };

    // 형식을 한 번 어긴 모델에게는 더 강하게 못박아 다시 물어봅니다.
    if (strict) {
      body.messages.push({
        role: "system",
        content:
          "직전 답이 형식을 어겼다. 이번에는 JSON 객체 하나만 출력하라. " +
          "생각 과정, 설명, 코드펜스, 머리말을 절대 쓰지 마라. 첫 글자는 { 여야 한다.",
      });
      // 온도를 조금 올려 같은 실패를 그대로 반복하지 않게 합니다.
      body.temperature = 0.2;
    }

    // 유료 웹 검색은 "web"일 때만 붙입니다.
    // 곡이 여러 개 묶여 있으므로 결과 수는 곡 수에 비례해 잡습니다.
    if (source === "web") {
      body.plugins = [
        {
          id: "web",
          max_results: Math.min(20, Math.max(3, songs.length * settings.webResultsPerSong)),
        },
      ];
    }

    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        ...referrerHeaders(),
      },
      signal: controller.signal,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      const hint = statusHint(res.status);
      return {
        ok: false,
        rateLimited: res.status === 429,
        status: res.status,
        // 원문을 남기되 앞에 사람이 읽을 수 있는 해석을 붙입니다.
        error: hint
          ? `${hint}\n(OpenRouter ${res.status}: ${raw.slice(0, 300)})`
          : `OpenRouter ${res.status}: ${raw.slice(0, 500)}`,
      };
    }

    const data = await res.json();

    // OpenRouter는 200을 주면서 본문에 error를 담아 보내는 경우가 있습니다
    // (공급자 쪽 실패). 이걸 안 보면 "JSON을 읽지 못했습니다"로 잘못 표시됩니다.
    if (data?.error) {
      const code = data.error.code;
      return {
        ok: false,
        rateLimited: code === 429,
        status: code || 200,
        error: `${statusHint(code) || "공급자 오류"}\n(${String(data.error.message || "").slice(0, 300)})`,
      };
    }

    const text = data?.choices?.[0]?.message?.content;
    if (!text) return { ok: false, status: 200, error: "응답에 텍스트가 없습니다." };

    const parsed = extractJson(text);
    if (!parsed) {
      return {
        ok: false,
        status: 200,
        // 호출부가 "형식만 어긴 것"과 "정말 실패"를 구분할 수 있게 표시합니다.
        parseFailed: true,
        model: data?.model || null,
        error:
          `모델 ${data?.model || aiModel(settings)}이(가) JSON 대신 다른 형식으로 답했습니다. ` +
          `이 모델은 생각 과정을 그대로 출력하는 유형일 수 있습니다 — 다른 모델을 고르거나 ` +
          `예비 모델을 걸어 주세요.\n(받은 내용: ${String(text).slice(0, 160)}…)`,
      };
    }

    // "free" 모드에서는 우리가 가져온 위키백과 자료가 곧 출처입니다.
    const grounding =
      source === "free"
        ? {
            cited: new Map(
              (freeContext || []).flatMap((c) => (c.sources || []).map((x) => [x.url, x.title]))
            ),
            perSong: freeContext,
          }
        : extractGrounding(data);

    return {
      ok: true,
      results: Array.isArray(parsed.results) ? parsed.results : [],
      // 폴백이 돌면 요청한 모델과 실제로 답한 모델이 다릅니다.
      // 판정에 어느 모델이 쓰였는지 남겨야 나중에 "이 판정 왜 이래"를 추적할 수 있습니다.
      usedModel: data.model || null,
      usage: data.usage?.total_tokens ?? null,
      // OpenRouter는 실제 청구액을 usage.cost로 알려줍니다. 화면에 그대로 보여줍니다 —
      // 검색이 요청당 과금이라 "얼마 나갔는지"를 방송부가 볼 수 있어야 합니다.
      cost: typeof data.usage?.cost === "number" ? data.usage.cost : 0,
      grounding,
    };
  } catch (e) {
    return {
      ok: false,
      status: null,
      error: e.name === "AbortError" ? "응답 시간 초과" : String(e.message || e),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 곡 목록을 심사합니다. 호출자가 이미 "아직 심사 안 된 곡"만 골라서 넘겨야 합니다.
 *
 * @param {{key: string, title: string, artist: string}[]} songs
 * @param {{settings?: object, deadline?: number}} options
 *   deadline — 이 시각(Date.now() 기준 ms)을 넘기면 남은 묶음을 시작하지 않습니다.
 *   서버리스 실행 시간에 잘려 결과를 통째로 잃는 걸 막기 위한 것입니다.
 *   못 끝낸 곡은 저장이 안 되므로 다음에 다시 실행하면 그대로 이어서 처리됩니다.
 */
export async function screenSongs(songs, { settings: rawSettings, deadline = null } = {}) {
  const settings = normalizeAiSettings(rawSettings);

  if (!aiEnabled()) {
    return {
      verdicts: [], errors: ["OPENROUTER_API_KEY가 설정되지 않았습니다."],
      calls: 0, tokens: 0, cost: 0, searches: 0, rateLimited: false, stoppedEarly: false,
    };
  }

  const batches = chunk(songs, settings.batchSize);
  const verdicts = [];
  const errors = [];
  let calls = 0;
  let tokens = 0;
  let cost = 0;
  let searches = 0;
  let rateLimited = false;
  let stoppedEarly = false;
  let cursor = 0;
  const usedModels = new Set();

  // ── 분당 요청 수 맞추기 ────────────────────────────────────────────────────
  // 한꺼번에 던지고 429를 맞은 뒤 재시도하는 것보다, 애초에 안 맞는 게 빠릅니다.
  // 작업자들이 이 슬롯을 나눠 가지므로 전체 요청 속도가 rpm을 넘지 않습니다.
  const intervalMs = Math.ceil(60000 / settings.rpm);
  let nextSlotAt = 0;

  async function takeSlot() {
    const now = Date.now();
    const at = Math.max(now, nextSlotAt);
    nextSlotAt = at + intervalMs;
    const wait = at - now;
    if (wait > 0) await sleep(wait);
  }

  async function worker() {
    for (;;) {
      if (rateLimited) return; // 하루 한도까지 걸렸으면 더 두드려도 다 실패합니다
      if (deadline && Date.now() >= deadline) {
        stoppedEarly = true;
        return;
      }

      const index = cursor++;
      if (index >= batches.length) return;
      const batch = batches[index];

      let out = null;
      let usedStrict = false;
      for (let attempt = 0; attempt <= settings.maxRetries; attempt++) {
        if (deadline && Date.now() >= deadline) {
          stoppedEarly = true;
          return;
        }
        await takeSlot();
        out = await callModel(batch, settings, { strict: usedStrict });
        calls += 1;
        if (out.ok) break;

        // 형식만 어긴 경우: 더 강하게 못박아 딱 한 번 더 물어봅니다.
        // 무료 모델은 생각을 본문에 쓰는 일이 잦은데, 대개 이 한 번으로 됩니다.
        // (web 모드에서는 이 재시도에도 검색이 한 번 더 붙어 그 묶음 비용이 두 배가 됩니다.
        //  그래도 묶음 하나를 통째로 버리는 것보단 낫습니다. 한 번만 합니다.)
        if (out.parseFailed && !usedStrict) {
          usedStrict = true;
          continue;
        }
        if (!out.rateLimited) break;

        // 429는 분당 한도일 수도, 하루 한도일 수도 있습니다.
        // 잠깐 쉬었다 다시 해 보고, 그래도 안 되면 위에서 전체를 멈춥니다.
        if (attempt < settings.maxRetries) {
          await sleep(settings.retryBaseMs * Math.pow(2, attempt));
        }
      }

      if (!out.ok) {
        errors.push(out.error);
        if (out.rateLimited) rateLimited = true;
        continue;
      }

      tokens += out.usage || 0;
      cost += out.cost || 0;
      if (out.usedModel) usedModels.add(out.usedModel);
      // 과금되는 검색은 web 모드뿐입니다. free는 위키백과라 0원입니다.
      if (settings.groundingSource === "web") searches += 1;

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
          // 무엇을 보고 판단했는지. 모델이 적은 주소를 실제 검색 결과와 대조해 걸러냅니다.
          sources:
            settings.groundingSource === "free"
              // 곡마다 우리가 직접 가져온 자료라 귀속이 확실합니다. 대조할 필요가 없습니다.
              ? out.grounding?.perSong?.[Number(r.i) - 1]?.sources || []
              : settings.groundingSource === "web"
              ? resolveSources(r.s, out.grounding)
              : [],
          queries: [],
          grounded: settings.grounded,
        });
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(MAX_IN_FLIGHT, batches.length) }, () => worker())
  );

  return {
    verdicts, errors, calls, tokens, cost, searches, rateLimited, stoppedEarly,
    usedModels: [...usedModels],
  };
}

/**
 * 연결 진단. 곡 한 개로 실제 호출을 한 번 해 보고, 나간 요청과 받은 응답을 그대로 돌려줍니다.
 *
 * 왜 따로 두나: 심사 실패는 "키가 없다 / 모델 이름이 다르다 / 크레딧이 없다 /
 * 한도 초과"가 전부 같은 문구로 뭉뚱그려져 보입니다. 원인을 가르려면 상태 코드와
 * 응답 본문 원문이 필요한데, 평소 화면에 그걸 다 띄우면 방송부에게는 소음입니다.
 */
export async function diagnose(rawSettings) {
  if (!aiEnabled()) {
    return { ok: false, reason: "OPENROUTER_API_KEY가 설정되지 않았습니다." };
  }

  const settings = normalizeAiSettings(rawSettings);
  const sample = [{ key: "t", title: "Dance The Night Away", artist: "TWICE" }];
  const out = await callModel(sample, settings);

  return {
    ok: out.ok,
    endpoint: ENDPOINT,
    model: aiModel(settings),
    grounded: settings.grounded,
    groundingSource: settings.groundingSource,
    status: out.status ?? (out.ok ? 200 : null),
    error: out.error || null,
    results: out.ok ? out.results : null,
    // 폴백이 걸려 있으면 요청한 모델과 다를 수 있습니다.
    usedModel: out.usedModel || null,
    usage: out.usage ?? null,
    cost: out.cost ?? null,
    // 검색이 실제로 돌았는지 확인하는 용도. 여기가 0이면 검색이 안 붙은 것입니다.
    citedCount: out.grounding?.cited?.size || 0,
    sources: out.ok
      ? [...(out.grounding?.cited?.entries() || [])].slice(0, 3).map(([url, title]) => ({ url, title }))
      : [],
  };
}

/**
 * 쓸 수 있는 모델 목록. 화면의 모델 칸을 채우는 데 씁니다.
 *
 * 왜 목록을 코드에 안 박나: OpenRouter 카탈로그는 수시로 바뀝니다.
 * 하드코딩해 두면 없어진 모델 이름이 기본값으로 남아 404가 나고,
 * 그때 방송부는 무엇으로 바꿔야 하는지 알 수가 없습니다.
 */
export async function listModels() {
  if (!aiEnabled()) return { ok: false, error: "OPENROUTER_API_KEY가 설정되지 않았습니다." };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(MODELS_ENDPOINT, {
      headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, ...referrerHeaders() },
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, error: `모델 목록을 못 받았습니다 (${res.status})` };

    const data = await res.json();
    const models = (data?.data || [])
      .map((m) => {
        const prompt = Number(m?.pricing?.prompt ?? 0);
        const completion = Number(m?.pricing?.completion ?? 0);
        return {
          id: m.id,
          name: m.name || m.id,
          // 100만 토큰당 달러. 0이면 무료 모델입니다.
          inPerM: Math.round(prompt * 1e6 * 1000) / 1000,
          outPerM: Math.round(completion * 1e6 * 1000) / 1000,
          free: prompt === 0 && completion === 0,
        };
      })
      // 싼 것부터. 분류 작업이라 비싼 모델을 쓸 이유가 없습니다.
      .sort((a, b) => a.inPerM + a.outPerM - (b.inPerM + b.outPerM));

    return { ok: true, models };
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "모델 목록 응답 시간 초과" : String(e.message || e) };
  } finally {
    clearTimeout(timer);
  }
}
