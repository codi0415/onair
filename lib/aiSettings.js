import { supabaseAdmin } from "./supabaseAdmin";

// 프리셋은 순수 상수라 lib/aiPresets.js에 있습니다(클라이언트도 씁니다).

// AI 사전심사 설정. 방송부가 화면에서 바꾸고 DB(app_settings)에 저장합니다.
//
// 왜 환경변수가 아닌가: 무료 한도에 걸리는 순간 바로 낮춰야 하는 값들입니다.
// 환경변수면 Vercel 설정 → 재배포를 거쳐야 해서 정작 급할 때 손을 못 씁니다.
// API 키만 환경변수로 남겨 둡니다(그건 화면에 노출되면 안 되는 값이라).

const SETTINGS_KEY = "ai_screening";

// ── OpenRouter 기준값 (2026-08 확인) ─────────────────────────────────────────
//   · 요청 한도는 충전한 크레딧에 따라 열립니다. 무료(:free) 모델은 분당·하루 한도가 낮습니다.
//   · 웹 검색(Exa): **요청당 $0.007** (결과 10개 포함, 추가 결과 1개당 $0.001)
//     → 검색 과금이 "요청 단위"라, 곡을 묶을수록 곡당 검색비가 그대로 나뉩니다.
//
// 그래서 기본값을 이렇게 잡았습니다:
//   batchSize 5 — 한 요청에 5곡. 208곡이면 42요청 ≈ 검색비 $0.3 정도.
//                 곡당 한 번씩 부르면 208요청 ≈ $1.5가 되고, 얻는 건 없습니다.
//                 출처는 모델이 곡별로 붙여서 답하게 하고 실제 검색 결과와 대조해
//                 걸러내므로, 묶어도 곡별 근거는 유지됩니다.
//   rpm 20      — Gemini 무료(분당 15회)보다 여유가 있습니다. 429가 나면 화면에서 낮추세요.
//   webResultsPerSong 2 — 한 요청에 결과 10개까지가 기본 요금에 포함되고 그 뒤로는 1개당 $0.001입니다.
//                 5곡 × 2개 = 딱 10개라, 여기서 하나만 올려도 요청당 비용이 70% 뜁니다.
//                 가사 페이지 하나만 잡혀도 판정에는 대개 충분해서 경계에 맞춰 뒀습니다.
export const DEFAULT_AI_SETTINGS = {
  enabled: true,
  // OpenRouter 모델 슬러그("공급자/모델" 형태). 카탈로그가 수시로 바뀌므로
  // 화면에서 '모델 목록 불러오기'로 실제 있는 이름을 고를 수 있게 해 뒀습니다.
  model: "google/gemini-2.5-flash-lite",
  // 예비 모델. 첫 모델이 한도에 걸리거나 공급자가 죽으면 OpenRouter가 순서대로 넘어갑니다.
  // 무료(:free) 모델은 하루 한도가 낮아서, 여러 개를 걸어 두면 하나가 막혀도 계속 돕니다.
  fallbackModels: [],
  // 근거를 어디서 가져올지.
  //   "free" — 우리가 위키백과에서 직접 가져옵니다. 완전 무료. 대신 문서가 있는 곡만 잡힙니다.
  //   "web"  — OpenRouter 웹 검색. 가사까지 닿아 가장 정확하지만 요청당 $0.007이 붙습니다.
  //   "off"  — 자료 없이 모델의 기억에만 기댑니다. 공짜지만 근거가 없습니다.
  //
  // 기본값을 free로 둔 이유: 키만 넣고 버튼을 눌렀다가 모르는 사이에 과금되면 안 됩니다.
  // 돈이 나가는 web은 방송부가 화면에서 직접 골라야 켜집니다.
  groundingSource: "free",
  // 무료 기본값 기준: 200곡 = 20요청으로 :free 모델 하루 한도(50회) 안에 들어옵니다.
  batchSize: 10,
  rpm: 15,
  webResultsPerSong: 1,
  // 한 번 실행에서 처리할 최대 곡 수. 화면에서 "전체 심사"를 눌러도 이 선에서 끊깁니다.
  maxPerRun: 200,
  // 429가 나면 이만큼 쉬었다가 다시 시도합니다(회당 2배씩 늘림).
  retryBaseMs: 4000,
  maxRetries: 2,
};

const LIMITS = {
  batchSize: [1, 20],
  rpm: [1, 600],
  maxPerRun: [1, 500],
  maxRetries: [0, 5],
  retryBaseMs: [500, 30000],
  webResultsPerSong: [1, 5],
};

function clampInt(value, fallback, [min, max]) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// 화면에서 온 값을 그대로 믿지 않습니다. 범위를 벗어나면 기본값으로 되돌립니다.
export function normalizeAiSettings(raw) {
  const base = { ...DEFAULT_AI_SETTINGS, ...(raw && typeof raw === "object" ? raw : {}) };
  return {
    enabled: base.enabled !== false,
    model: typeof base.model === "string" && base.model.trim() ? base.model.trim().slice(0, 120) : DEFAULT_AI_SETTINGS.model,
    // OpenRouter의 models 배열은 상한이 있습니다. 넉넉히 3개까지만 받습니다.
    fallbackModels: (Array.isArray(base.fallbackModels) ? base.fallbackModels : [])
      .filter((m) => typeof m === "string" && m.trim())
      .map((m) => m.trim().slice(0, 120))
      .slice(0, 3),
    ...(() => {
      // 예전 설정에는 grounded(true/false)만 있었습니다. 그 값을 새 항목으로 옮깁니다.
      //
      // ⚠ base가 아니라 raw를 봐야 합니다. base는 기본값과 병합된 값이라
      // groundingSource가 항상 채워져 있어서, "원본에 그 항목이 있었는지"를 판단할 수 없습니다.
      const given = raw && typeof raw === "object" ? raw.groundingSource : undefined;
      const src = ["web", "free", "off"].includes(given)
        ? given
        : raw?.grounded === false
        ? "off"
        : DEFAULT_AI_SETTINGS.groundingSource;
      // grounded는 "근거가 붙는가"라는 뜻으로 계속 씁니다(DB 컬럼과 화면이 이 값을 봅니다).
      return { groundingSource: src, grounded: src !== "off" };
    })(),
    batchSize: clampInt(base.batchSize, DEFAULT_AI_SETTINGS.batchSize, LIMITS.batchSize),
    rpm: clampInt(base.rpm, DEFAULT_AI_SETTINGS.rpm, LIMITS.rpm),
    webResultsPerSong: clampInt(base.webResultsPerSong, DEFAULT_AI_SETTINGS.webResultsPerSong, LIMITS.webResultsPerSong),
    maxPerRun: clampInt(base.maxPerRun, DEFAULT_AI_SETTINGS.maxPerRun, LIMITS.maxPerRun),
    retryBaseMs: clampInt(base.retryBaseMs, DEFAULT_AI_SETTINGS.retryBaseMs, LIMITS.retryBaseMs),
    maxRetries: clampInt(base.maxRetries, DEFAULT_AI_SETTINGS.maxRetries, LIMITS.maxRetries),
  };
}

export async function getAiSettings() {
  const { data, error } = await supabaseAdmin
    .from("app_settings")
    .select("value")
    .eq("key", SETTINGS_KEY)
    .maybeSingle();

  if (error) {
    // 설정을 못 읽으면 기본값으로 돕니다. 여기서 막으면 심사 기능 전체가 죽습니다.
    console.error("AI 설정 조회 실패:", error.message);
    return normalizeAiSettings(null);
  }

  return normalizeAiSettings(data?.value);
}

export async function saveAiSettings(patch) {
  const current = await getAiSettings();
  const next = normalizeAiSettings({ ...current, ...patch });

  const { error } = await supabaseAdmin
    .from("app_settings")
    .upsert({ key: SETTINGS_KEY, value: next, updated_at: new Date().toISOString() }, { onConflict: "key" });

  if (error) {
    console.error("AI 설정 저장 실패:", error.message);
    return { ok: false, error: "설정 저장에 실패했습니다.", settings: current };
  }

  return { ok: true, settings: next };
}

// 웹 검색 요금 (OpenRouter · Exa 기준, 2026-08). 요청 단위로 붙습니다.
const WEB_SEARCH_BASE_USD = 0.007; // 결과 10개 포함
const WEB_SEARCH_EXTRA_USD = 0.001; // 10개 초과분 1개당

// 화면에 "이 설정이면 몇 요청 · 얼마 · 얼마나 걸리는가"를 보여주기 위한 계산.
// 숫자를 직접 보여줘야 방송부가 batchSize·rpm을 감으로 만지지 않습니다.
// 검색이 요청당 과금이라, 묶음 크기를 바꾸면 비용이 바로 눈에 보여야 합니다.
export function quotaEstimate(settings, songCount) {
  const s = normalizeAiSettings(settings);
  const requests = Math.ceil(songCount / s.batchSize);

  // 요청 하나당 요청하는 검색 결과 수(= 곡 수 × 곡당 결과 수, 상한 20).
  const resultsPerRequest = Math.min(20, Math.max(3, s.batchSize * s.webResultsPerSong));
  const perRequestUsd =
    WEB_SEARCH_BASE_USD + Math.max(0, resultsPerRequest - 10) * WEB_SEARCH_EXTRA_USD;

  const minutes = requests / Math.max(1, s.rpm);

  // 유료 검색은 "web"일 때만 붙습니다. "free"(위키백과)는 우리가 직접 가져오므로 0원입니다.
  const paidSearch = s.groundingSource === "web";

  return {
    requests,
    // 검색 과금 단위는 "요청"입니다. 곡 수가 아닙니다 — 묶으면 그만큼 줄어듭니다.
    searches: paidSearch ? requests : 0,
    // 모델 토큰값은 모델마다 달라 여기서 못 셉니다. 검색비만 추정하고,
    // 실제 총액은 실행 후 OpenRouter가 알려주는 usage.cost로 보여줍니다.
    searchCostUsd: paidSearch ? Math.round(requests * perRequestUsd * 1000) / 1000 : 0,
    resultsPerRequest,
    estimatedSeconds: Math.ceil(minutes * 60),
  };
}

export { SETTINGS_KEY as AI_SETTINGS_KEY };
