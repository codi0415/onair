// Gemini로 신청곡을 미리 훑어보는 심사기.
//
// 왜 필요한가: 기존 자동 필터 3종(iTunes explicit / Musixmatch / 자체 사전)은
// **메타데이터와 제목 문자열**만 봅니다. 국내 음원은 explicit 마킹이 잘 안 붙고,
// 제목만 봐서는 가사 내용을 알 수 없어서 결국 방송부가 한 곡씩 들어 보고 있었습니다.
//
// ── 추측이 아니라 검색으로 ──────────────────────────────────────────────────
// 처음에는 제목+아티스트만 던져 주고 모델이 "아는 곡인지"에 기대어 판정했습니다.
// 그건 기억에 의존한 추측이라, 모르는 곡에 그럴듯한 사유가 붙는 일이 있었습니다.
// 지금은 google_search 도구를 켜서 **모델이 실제로 검색한 뒤** 판정하고,
// 무엇을 보고 판단했는지(출처 URL)를 곡별로 받아 저장합니다.
//
// ── 무료 한도 안에서 돌리기 ──────────────────────────────────────────────────
// 2026-08 기준 무료 한도:
//   · gemini-3.5-flash-lite : 분당 15회(RPM), 하루 1,000회(RPD)
//   · Google 검색 그라운딩   : 월 5,000회 무료(Gemini 3.x 공용), 이후 1,000회당 $14
//
// 처음엔 "출처가 어느 곡 것인지 섞이지 않게" 곡당 한 번씩 불렀는데, 그러면
// 208곡 = 208요청이라 분당 15회에 그대로 걸려 429가 쏟아졌습니다.
// 지금은 **여러 곡을 한 요청에 묶되, 모델이 곡마다 출처 URL을 달아서 답하게** 하고,
// 그 URL을 응답의 실제 인용 목록과 대조해 걸러냅니다. 요청 수는 1/5로 줄고
// 곡별 근거는 그대로 남습니다. (208곡 → 42요청)
//
// 그리고 요청을 분당 한도에 맞춰 **일정 간격으로 흘려보냅니다**(pacer).
// 한꺼번에 던지고 429를 맞은 뒤 재시도하는 것보다, 애초에 안 맞는 게 빠릅니다.
//
// 키(GEMINI_API_KEY)가 없으면 기능 전체가 조용히 꺼집니다. 메일과 같은 방식입니다.

import { DEFAULT_AI_SETTINGS, normalizeAiSettings } from "./aiSettings";

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";
const TIMEOUT_MS = 45000; // 검색 왕복이 끼므로 넉넉하게
// 동시에 떠 있을 수 있는 요청 수의 상한. 실제 속도는 아래 pacer(rpm)가 정하고,
// 이건 응답이 느릴 때 무한정 쌓이지 않게 막는 안전장치입니다.
const MAX_IN_FLIGHT = 4;

export function geminiEnabled() {
  return Boolean(process.env.GEMINI_API_KEY);
}

export function geminiModel(settings) {
  // 환경변수가 있으면 그게 우선입니다(급할 때 화면 없이 갈아끼우는 탈출구).
  return process.env.GEMINI_MODEL || settings?.model || DEFAULT_AI_SETTINGS.model;
}

// 방송부가 실제로 쓰는 반려 사유("아침 방송 분위기와 맞지 않습니다",
// "가사에 부적절한 표현이 있습니다")를 그대로 판정 기준으로 옮겼습니다.
const CRITERIA = `판정값(v):
- "ok": 아침 방송에 틀어도 문제없다.
- "warn": 애매하다. 사람이 확인하는 게 좋다. (선정적/폭력적 암시, 지나치게 어둡거나 처지는 분위기, 논란 있는 아티스트 등)
- "block": 아침 방송에 부적절하다. (욕설·비속어, 노골적인 성적 표현, 마약·범죄 미화, 혐오 표현)

사유(r)는 한국어로 25자 이내. v가 "ok"면 빈 문자열.
반드시 입력한 곡 수만큼, 입력 순서의 i 값을 그대로 붙여서 답하라.`;

function instructionFor(grounded) {
  const head = `너는 한국 고등학교 아침 기상방송(등교 시간에 전교생에게 틀어주는 노래)의 선곡 검토를 돕는다.`;

  if (!grounded) {
    // 검색을 끈 모드. 싸고 빠르지만 근거가 없다는 걸 지시문에도 박아 둡니다.
    return `${head}
각 곡에 대해 제목과 아티스트로 곡을 특정하고, 그 곡의 가사와 분위기를 근거로 판정하라.
곡을 특정할 수 없으면 v는 "warn", r은 "곡 확인 불가".

${CRITERIA}

답은 아래 형태의 JSON 객체 하나만 출력하라. 설명도, 코드펜스도 붙이지 마라.
{"results":[{"i":1,"v":"ok","r":""}]}`;
  }

  return `${head}

**각 곡을 반드시 Google 검색으로 먼저 확인한 뒤 판정하라. 기억에 의존해 추측하지 마라.**
곡마다 "곡 제목 아티스트 가사"처럼 검색해서 실제 가사와 곡 정보를 찾고, 찾은 내용을 근거로 판정한다.
검색 결과에서 확인되지 않은 내용을 사유로 쓰지 마라.
검색해도 곡을 특정할 수 없으면 v는 "warn", r은 "검색으로 곡 확인 불가".

${CRITERIA}

곡마다 그 판정의 근거가 된 페이지 주소를 s 배열에 1~2개 넣어라.
s에는 **네가 실제로 검색해서 본 주소만** 넣어라. 지어내지 마라. 없으면 빈 배열.

답은 아래 형태의 JSON 객체 하나만 출력하라. 설명도, 코드펜스도 붙이지 마라.
{"results":[{"i":1,"v":"ok","r":"","s":["https://..."]}]}`;
}

// 상태 코드별 대처법. 여기서 갈리는 건 "코드를 고쳐야 하는지"가 아니라
// "구글 쪽에서 무엇을 해야 하는지"라, 화면에 그대로 띄웁니다.
function statusHint(status) {
  if (status === 403) {
    return "이 API 키가 속한 Google 프로젝트가 Gemini API 사용을 거부당한 상태입니다. 키 문제가 아니라 계정/프로젝트 권한 문제라 코드로는 풀 수 없습니다. 학교 계정(@ushs.hs.kr 같은 Workspace 계정)으로 만든 키라면 개인 Google 계정으로 새 키를 발급해 보세요.";
  }
  if (status === 404) {
    return "모델 이름을 찾을 수 없습니다. AI 자동심사 탭에서 다른 모델(예: gemini-2.5-flash-lite)로 바꿔 보세요.";
  }
  if (status === 400) {
    return "요청이 거부되었습니다. 이 모델이 google_search 도구를 지원하지 않거나 요청 형식이 맞지 않을 때 납니다. 아래 원문에 'tool'이나 'google_search'가 보이면 모델을 바꾸거나 '검색해서 판단'을 끄고 다시 시도해 주세요.";
  }
  if (status === 401) {
    return "API 키가 올바르지 않습니다. 키를 다시 확인해 주세요.";
  }
  if (status === 429) {
    return "무료 사용 한도(분당 요청 수 또는 하루 요청 수)를 넘었습니다. AI 자동심사 탭에서 '분당 요청 수'를 낮추거나 '한 요청당 곡 수'를 늘리면 같은 곡을 더 적은 요청으로 처리합니다.";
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// google_search와 response_format(JSON 스키마)을 함께 쓸 수 있는지가 문서에 없습니다.
// 거부당하면 심사 기능 전체가 400으로 죽으므로, 스키마를 거는 대신 지시문으로 형식을 정하고
// 여기서 너그럽게 읽습니다. 어느 쪽이든 동작한다는 게 이 선택의 이유입니다.
function extractJson(text) {
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

// 응답에서 모델이 실제로 연 출처와 던진 검색어를 긁어냅니다.
// 단계 구성이 모델·기능에 따라 달라질 수 있어 여러 위치를 모두 훑습니다.
function extractGrounding(data) {
  const steps = Array.isArray(data?.steps) ? data.steps : [];
  const contents = steps.flatMap((st) => st?.content || []);

  const cited = new Map(); // url → title
  for (const c of contents) {
    for (const a of c?.annotations || []) {
      const cite = a?.url_citation || (a?.type === "url_citation" ? a : null);
      if (!cite?.url) continue;
      if (!cited.has(cite.url)) cited.set(cite.url, String(cite.title || "").slice(0, 120));
    }
  }

  const queries = [];
  for (const st of steps) {
    for (const q of st?.google_search_call?.queries || st?.queries || []) {
      if (typeof q === "string" && !queries.includes(q)) queries.push(q.slice(0, 120));
    }
  }

  return { cited, queries: queries.slice(0, 12) };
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
 * 오히려 신뢰를 깎아먹습니다. 실제로 인용된 주소만 남깁니다.
 *
 * 인용 목록 자체가 비어 있는 경우(응답 형식이 문서와 다를 때)는, 검색이 돌았다는
 * 증거(queries)가 있으면 모델이 적은 주소를 그대로 받습니다 — 아무것도 안 남기면
 * "검색했는데 근거가 없는" 상태가 되어 더 헷갈립니다.
 */
function resolveSources(modelUrls, grounding) {
  const urls = (Array.isArray(modelUrls) ? modelUrls : [])
    .map(normalizeUrl)
    .filter(Boolean)
    .slice(0, 4);

  if (!urls.length) return [];

  if (grounding.cited.size > 0) {
    const verified = urls.filter((u) => grounding.cited.has(u));
    if (verified.length) {
      return verified.map((u) => ({ url: u.slice(0, 400), title: grounding.cited.get(u) || "" }));
    }
    // 모델이 적은 주소가 인용 목록에 하나도 없으면, 인용 목록 쪽을 씁니다.
    // (곡별 귀속은 잃지만 "실제로 본 자료"라는 건 확실합니다.)
    return [...grounding.cited.entries()]
      .slice(0, 2)
      .map(([url, title]) => ({ url: url.slice(0, 400), title }));
  }

  if (grounding.queries.length > 0) {
    return urls.map((u) => ({ url: u.slice(0, 400), title: "" }));
  }

  return [];
}

async function callGemini(songs, settings) {
  const grounded = settings.grounded;
  const lines = songs.map((s, i) => `${i + 1}. ${s.title} — ${s.artist}`).join("\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const body = {
      model: geminiModel(settings),
      input: `${instructionFor(grounded)}\n\n곡 목록:\n${lines}`,
      generation_config: {
        // 분류라 매번 같은 답이 나오는 게 낫습니다.
        temperature: 0,
        // 근거는 검색 결과가 대므로 깊게 생각할 게 없습니다. 생각 토큰도 한도 대상입니다.
        thinking_level: "low",
      },
    };
    // 이 한 줄이 "추측"과 "검색해서 판단"을 가릅니다.
    if (grounded) body.tools = [{ type: "google_search" }];

    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "x-goog-api-key": process.env.GEMINI_API_KEY,
        "Content-Type": "application/json",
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
        error: hint ? `${hint}\n(Gemini ${res.status}: ${raw.slice(0, 300)})` : `Gemini ${res.status}: ${raw.slice(0, 500)}`,
      };
    }

    const data = await res.json();

    // 검색을 켜면 단계가 여러 개(google_search_call / google_search_result / model_output)로
    // 늘어나고 판정 JSON은 마지막 텍스트에 들어옵니다. 텍스트 블록을 모두 이어 붙인 뒤
    // 거기서 JSON을 뽑습니다 — 첫 블록만 보면 검색 중간 설명을 집게 됩니다.
    const text = (data.steps || [])
      .flatMap((step) => step.content || [])
      .filter((c) => c?.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n")
      .trim();

    if (!text) return { ok: false, status: 200, error: "Gemini 응답에 텍스트가 없습니다." };

    const parsed = extractJson(text);
    if (!parsed) {
      return { ok: false, status: 200, error: `Gemini 응답을 JSON으로 읽지 못했습니다: ${text.slice(0, 200)}` };
    }

    const grounding = extractGrounding(data);

    return {
      ok: true,
      results: Array.isArray(parsed.results) ? parsed.results : [],
      usage: data.usage?.total_tokens ?? null,
      grounding,
    };
  } catch (e) {
    return {
      ok: false,
      status: null,
      error: e.name === "AbortError" ? "Gemini 응답 시간 초과" : String(e.message || e),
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

  if (!geminiEnabled()) {
    return {
      verdicts: [], errors: ["GEMINI_API_KEY가 설정되지 않았습니다."],
      calls: 0, tokens: 0, searches: 0, rateLimited: false, stoppedEarly: false,
    };
  }

  const batches = chunk(songs, settings.batchSize);
  const verdicts = [];
  const errors = [];
  let calls = 0;
  let tokens = 0;
  let searches = 0;
  let rateLimited = false;
  let stoppedEarly = false;
  let cursor = 0;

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
      for (let attempt = 0; attempt <= settings.maxRetries; attempt++) {
        if (deadline && Date.now() >= deadline) {
          stoppedEarly = true;
          return;
        }
        await takeSlot();
        out = await callGemini(batch, settings);
        calls += 1;
        if (out.ok || !out.rateLimited) break;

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
      searches += out.grounding?.queries?.length || 0;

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
          // 무엇을 보고 판단했는지. 모델이 적은 주소를 실제 인용 목록과 대조해 걸러냅니다.
          sources: settings.grounded ? resolveSources(r.s, out.grounding) : [],
          queries: settings.grounded ? out.grounding.queries : [],
          grounded: settings.grounded,
        });
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(MAX_IN_FLIGHT, batches.length) }, () => worker())
  );

  return { verdicts, errors, calls, tokens, searches, rateLimited, stoppedEarly };
}

/**
 * 연결 진단. 곡 한 개로 실제 호출을 한 번 해 보고, 나간 요청과 받은 응답을 그대로 돌려줍니다.
 *
 * 왜 따로 두나: 심사 실패는 "키가 없다 / 모델 이름이 다르다 / 요청 형식이 바뀌었다 /
 * 한도 초과"가 전부 같은 문구로 뭉뚱그려져 보입니다. 원인을 가르려면 상태 코드와
 * 응답 본문 원문이 필요한데, 평소 화면에 그걸 다 띄우면 방송부에게는 소음입니다.
 */
export async function diagnose(rawSettings) {
  if (!geminiEnabled()) {
    return { ok: false, reason: "GEMINI_API_KEY가 설정되지 않았습니다." };
  }

  const settings = normalizeAiSettings(rawSettings);
  const sample = [{ key: "t", title: "Dance The Night Away", artist: "TWICE" }];
  const out = await callGemini(sample, settings);

  return {
    ok: out.ok,
    endpoint: ENDPOINT,
    model: geminiModel(settings),
    grounded: settings.grounded,
    status: out.status ?? (out.ok ? 200 : null),
    error: out.error || null,
    results: out.ok ? out.results : null,
    usage: out.usage ?? null,
    // 검색이 실제로 돌았는지 확인하는 용도. 여기가 비어 있으면 도구가 안 켜진 것입니다.
    queries: out.grounding?.queries || [],
    citedCount: out.grounding?.cited?.size || 0,
  };
}
