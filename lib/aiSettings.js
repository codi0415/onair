import { supabaseAdmin } from "./supabaseAdmin";

// AI 사전심사 설정. 방송부가 화면에서 바꾸고 DB(app_settings)에 저장합니다.
//
// 왜 환경변수가 아닌가: 무료 한도에 걸리는 순간 바로 낮춰야 하는 값들입니다.
// 환경변수면 Vercel 설정 → 재배포를 거쳐야 해서 정작 급할 때 손을 못 씁니다.
// API 키만 환경변수로 남겨 둡니다(그건 화면에 노출되면 안 되는 값이라).

const SETTINGS_KEY = "ai_screening";

// ── 무료 한도 기준값 (2026-08 확인) ──────────────────────────────────────────
//   · gemini-3.5-flash-lite 무료: 분당 15회(RPM), 하루 1,000회(RPD)
//   · Google 검색 그라운딩: 월 5,000회 무료(Gemini 3.x 공용), 이후 1,000회당 $14
//
// 그래서 기본값을 이렇게 잡았습니다:
//   rpm 12      — 15에서 여유를 둡니다. 딱 15로 두면 타이밍이 조금만 흔들려도 429가 납니다.
//   batchSize 5 — 한 요청에 5곡. 곡당 한 번씩 부르면 208곡 = 208요청이라 RPM에 바로 걸립니다.
//                 묶으면 42요청으로 줄어듭니다. 출처는 모델이 곡별로 붙여서 답하게 하고
//                 실제 인용 목록과 대조해 걸러내므로, 묶어도 곡별 근거는 유지됩니다.
export const DEFAULT_AI_SETTINGS = {
  enabled: true,
  model: "gemini-3.5-flash-lite",
  // 검색을 끄면 예전처럼 모델의 기억에 기대는 추측이 됩니다. 싸고 빠르지만 근거가 없습니다.
  grounded: true,
  batchSize: 5,
  rpm: 12,
  // 한 번 실행에서 처리할 최대 곡 수. 화면에서 "전체 심사"를 눌러도 이 선에서 끊깁니다.
  maxPerRun: 200,
  // 429가 나면 이만큼 쉬었다가 다시 시도합니다(회당 2배씩 늘림).
  retryBaseMs: 4000,
  maxRetries: 2,
};

const LIMITS = {
  batchSize: [1, 20],
  rpm: [1, 300],
  maxPerRun: [1, 500],
  maxRetries: [0, 5],
  retryBaseMs: [500, 30000],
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
    model: typeof base.model === "string" && base.model.trim() ? base.model.trim().slice(0, 80) : DEFAULT_AI_SETTINGS.model,
    grounded: base.grounded !== false,
    batchSize: clampInt(base.batchSize, DEFAULT_AI_SETTINGS.batchSize, LIMITS.batchSize),
    rpm: clampInt(base.rpm, DEFAULT_AI_SETTINGS.rpm, LIMITS.rpm),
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

// 화면에 "이 설정이면 무료 한도 안에서 몇 곡까지 되는가"를 보여주기 위한 계산.
// 숫자를 직접 보여줘야 방송부가 batchSize·rpm을 감으로 만지지 않습니다.
export function quotaEstimate(settings, songCount) {
  const s = normalizeAiSettings(settings);
  const requests = Math.ceil(songCount / s.batchSize);
  // 그라운딩은 요청이 아니라 모델이 실제로 던진 검색 쿼리 수로 과금됩니다.
  // 묶음 안의 곡마다 최소 한 번은 검색한다고 보고 곡 수로 잡습니다(보수적).
  const searches = s.grounded ? songCount : 0;
  const minutes = requests / Math.max(1, s.rpm);

  return {
    requests,
    searches,
    // 초 단위로 올려 보여줍니다. 분 단위면 "0분"이 떠서 감이 안 옵니다.
    estimatedSeconds: Math.ceil(minutes * 60),
    freeSearchPerMonth: 5000,
    freeRequestsPerDay: 1000,
    freeRpm: 15,
  };
}

export { SETTINGS_KEY as AI_SETTINGS_KEY };
